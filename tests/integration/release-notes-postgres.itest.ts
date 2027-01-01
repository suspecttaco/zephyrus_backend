import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { CreateReleaseNote } from "../../src/application/use-cases/release-notes/create-release-note.js";
import { DeleteReleaseNote } from "../../src/application/use-cases/release-notes/delete-release-note.js";
import { MaterializeReleaseNotifications } from "../../src/application/use-cases/release-notes/materialize-release-notifications.js";
import { ListPendingReleaseNotes } from "../../src/application/use-cases/release-notes/list-pending-release-notes.js";
import { civilToIso } from "../../src/domain/civil-date.js";
import { ReleaseNoteStatus, UserRole } from "../../src/domain/enums.js";
import { UnauthenticatedError } from "../../src/domain/errors.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { defineReleaseNoteRepositoryContract } from "../contracts/release-note-repository-contract.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { day, newReleaseNote, publishedNote } from "../support/release-note-support.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const TABLES = "CreateReleaseNotes1793789280000";
const HISTORY = "LoadReleaseNotesHistory1793789340000";
const NOTIFICATIONS = "ReleaseNoteNotifications1793789400000";

const EXPECTED_HISTORY = [
    [
        "2026-12-22",
        "Primera versión publicada de la app.\n\n" +
            "- La mensualidad de una compra hecha el mismo día del corte ya se puede pagar, según tu zona horaria.",
    ],
    [
        "2026-12-24",
        [
            "Diseño renovado y más control sobre tu cuenta.",
            "",
            "- Toda la app tiene un diseño nuevo, con el menú arriba en la computadora y abajo en el teléfono.",
            "- Los formularios se abren sobre la pantalla en la que estás, y movimientos y compras a plazos comparten una sola vista.",
            "- Puedes verificar tu correo y recuperar tu contraseña; para cambiar la contraseña o el correo te enviamos un código.",
            "- Puedes eliminar tu cuenta desde el Perfil; antes verás lo que tienes pendiente en cada hogar.",
            "- Para agregar a alguien a un hogar basta su correo, y ves el nombre de cada integrante.",
            "- Ves las compras a plazos de todas tus tarjetas en un solo lugar.",
            "- El monto a pagar sale del estado de cuenta ya cerrado, y el total del mes incluye lo gastado después del corte.",
            "- Reintentar un gasto compartido ya no lo duplica.",
            "- La sesión se conserva aunque el servidor tarde en responder.",
        ].join("\n"),
    ],
    [
        "2026-12-25",
        [
            "Las mensualidades se cargan solas.",
            "",
            "- Cada mensualidad aparece cargada al abrir su ciclo; ya no hay que pagarla una por una y puedes seguir adelantando pagos. Tus compras vigentes se ajustaron.",
            "- En gastos, ingresos y compras a plazos puedes indicar la «Fecha de asiento», para que cuenten en el ciclo en que el banco los registró.",
            "- «Debes este mes» muestra por separado lo pendiente del último corte y lo gastado después.",
            "- Se corrigieron las cifras del ciclo de cada tarjeta y de los cortes de la agenda.",
            "- La búsqueda de movimientos, categorías y contactos encuentra las palabras con o sin acentos.",
            "- Los textos que genera la app salen en español y con acentos.",
        ].join("\n"),
    ],
];

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineReleaseNoteRepositoryContract("postgres", () => createPostgresBackend(dataSource));

void test("R4: dos altas simultáneas en la misma fecha dejan una sola entrada", async () => {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const create = new CreateReleaseNote({
        notes: repos.releaseNoteRepository,
        unitOfWork: repos.unitOfWork,
        now: () => new Date(),
    });
    const context = { ownerUserId: DEMO_USER_ID, role: UserRole.SYSTEM_ADMIN };
    const attempts = await Promise.allSettled(
        [1, 2, 3, 4].map(() => create.execute({ context, date: day("2027-02-01"), text: "Una" })),
    );
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    assert.equal((await repos.releaseNoteRepository.search({ page: 1, limit: 10 })).total, 1);
});

void test("R11: marcas simultáneas conservan la mayor", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const instants = [3, 9, 1, 7, 5].map((hour) => new Date(Date.UTC(2027, 0, 10, hour)));
    await Promise.all(instants.map((instant) => repos.releaseNoteRepository.advanceSeen(DEMO_USER_ID, instant)));
    assert.equal((await repos.releaseNoteRepository.findSeen(DEMO_USER_ID))?.toISOString(), "2027-01-10T09:00:00.000Z");
});

void test("R16: no se puede insertar la marca de una cuenta eliminada", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await dataSource.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [DEMO_USER_ID]);
    await assert.rejects(repos.releaseNoteRepository.advanceSeen(DEMO_USER_ID, new Date()), UnauthenticatedError);
    assert.equal(await repos.releaseNoteRepository.findSeen(DEMO_USER_ID), null);
});

const materializer = (repos: ReturnType<typeof createPostgresRepositories>) =>
    new MaterializeReleaseNotifications({
        notes: repos.releaseNoteRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
        unitOfWork: repos.unitOfWork,
    });

void test("R21, R25: consultas simultáneas dejan un aviso y borrar el borrador lo elimina con él", async () => {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const note = publishedNote("2030-01-01T00:00:00.000Z");
    await repos.releaseNoteRepository.create(note);
    const materialize = materializer(repos);
    await Promise.all([1, 2, 3, 4].map(() => materialize.execute(DEMO_USER_ID)));
    assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 1);

    await repos.releaseNoteRepository.save(note.apply({ status: ReleaseNoteStatus.DRAFT }, new Date()));
    const remove = new DeleteReleaseNote({
        notes: repos.releaseNoteRepository,
        notifications: repos.notificationRepository,
        unitOfWork: repos.unitOfWork,
    });
    await remove.execute({ context: { ownerUserId: DEMO_USER_ID, role: UserRole.SYSTEM_ADMIN }, noteId: note.id });
    assert.equal(await repos.releaseNoteRepository.findById(note.id), null);
    assert.deepEqual(await dataSource.query(`SELECT id FROM notificaciones`), []);
});

void test("R28: una cuenta eliminada no recibe avisos", async () => {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await repos.releaseNoteRepository.create(publishedNote("2030-01-01T00:00:00.000Z"));
    await dataSource.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [DEMO_USER_ID]);
    await materializer(repos).execute(DEMO_USER_ID);
    assert.deepEqual(await dataSource.query(`SELECT id FROM notificaciones`), []);
});

void test("R31: la migración de los avisos baja borrándolos y vuelve a subir con sus restricciones", async () => {
    await createPostgresBackend(dataSource);
    const current = await connectTestDataSource({ dropSchema: true });
    try {
        await migrateToLatest(current);
        const repos = createPostgresRepositories(current);
        const note = publishedNote("2030-01-01T00:00:00.000Z");
        await repos.releaseNoteRepository.create(note);
        await current.query(
            `INSERT INTO users (id, email, password_hash, name, role, created_at)
             VALUES ($1, 'aviso@example.test', 'h', 'A', 'MEMBER', '2026-11-01T00:00:00Z')`,
            [DEMO_USER_ID],
        );
        await materializer(repos).execute(DEMO_USER_ID);
        await assert.rejects(
            current.query(`UPDATE notificaciones SET monto_centavos = 100`),
            /ck_notificaciones_monto/,
        );
        await assert.rejects(current.query(`UPDATE notificaciones SET novedad_id = NULL`), /ck_notificaciones_/);
        await assert.rejects(
            current.query(
                `INSERT INTO notificaciones (id, usuario_id, tipo, monto_centavos, mensaje, creado_en, cuenta_id, fecha_corte)
                 VALUES ($1, $2, 'CARD_CUTOFF_REMINDER', NULL, 'x', now(), $1, '2030-01-01')`,
                [randomUUID(), DEMO_USER_ID],
            ),
            /ck_notificaciones_monto/,
        );
        assert.equal(await revertLastMigration(current), NOTIFICATIONS);
        assert.deepEqual(await current.query(`SELECT id FROM notificaciones`), []);
        assert.deepEqual(await migrateToLatest(current), [NOTIFICATIONS]);
    } finally {
        await current.destroy();
    }
});

void test("R13, R18: la migración carga el historial sin aviso, y baja y sube", async () => {
    const position = migrations.findIndex((migration) => new migration().name === HISTORY);
    const current = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position + 1) });
    const repos = createPostgresRepositories(current);
    const stored = async () => (await repos.releaseNoteRepository.search({ page: 1, limit: 10, order: "asc" })).items;
    const tables = () =>
        current.query<unknown[]>(
            `SELECT 1 FROM information_schema.tables WHERE table_name IN ('novedades', 'novedades_vistas')`,
        );
    try {
        await migrateToLatest(current);
        const notes = await stored();
        assert.deepEqual(
            notes.map((note) => [civilToIso(note.date), note.text]),
            EXPECTED_HISTORY,
        );
        for (const note of notes) {
            const midnight = `${civilToIso(note.date)}T00:00:00.000Z`;
            assert.deepEqual(
                [note.status, note.announce, note.firstPublishedAt?.toISOString(), note.createdAt.toISOString()],
                ["PUBLISHED", false, midnight, midnight],
            );
        }
        await current.query(
            `INSERT INTO users (id, email, password_hash, name, role, created_at)
             VALUES ($1, 'antigua@example.test', 'h', 'A', 'MEMBER', '2026-11-01T00:00:00Z')`,
            [DEMO_USER_ID],
        );
        const pending = new ListPendingReleaseNotes(repos.releaseNoteRepository, repos.userRepository);
        const context = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
        assert.deepEqual(await pending.execute({ context }), { notes: [], through: null });

        assert.equal(await revertLastMigration(current), HISTORY);
        assert.deepEqual(await stored(), []);
        const own = newReleaseNote({ date: day("2026-12-24"), text: "Escrita a mano" });
        await repos.releaseNoteRepository.create(own);
        assert.deepEqual(await migrateToLatest(current), [HISTORY]);
        assert.deepEqual(
            (await stored()).map((note) => note.text),
            [EXPECTED_HISTORY[0][1], "Escrita a mano", EXPECTED_HISTORY[2][1]],
        );
        assert.equal(await revertLastMigration(current), HISTORY);
        assert.deepEqual(
            (await stored()).map((note) => note.id),
            [own.id],
        );
        assert.equal(await revertLastMigration(current), TABLES);
        assert.equal((await tables()).length, 0);
        assert.deepEqual(await migrateToLatest(current), [TABLES, HISTORY]);
    } finally {
        await current.destroy();
    }
});
