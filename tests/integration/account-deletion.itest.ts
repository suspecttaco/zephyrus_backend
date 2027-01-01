import { remindUser, reminderDeps } from "../support/payment-reminders.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { AccountTokenPurpose, newAccountToken } from "../../src/domain/entities/account-token.js";
import { AccountType, UserRole } from "../../src/domain/enums.js";
import { UnauthenticatedError } from "../../src/domain/errors.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import {
    DELETION_PASSWORD,
    deleteAccount,
    deletionWorld,
    fetchApi,
    sharedFigures,
    signUp,
} from "../support/account-deletion-world.js";
import { supportChange } from "../contracts/support-request-repository-contract.js";
import { serve, testJwtConfig } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { joinByInvitation } from "../support/invitations.js";

const NAME = "AccountDeletion1793788560000";

// Cada columna que apunta a un usuario y qué hace con ella el borrado de la cuenta.
const COLUMNS: Record<string, "delete" | "keep" | "anonymize"> = {
    "users.id": "anonymize",
    "accounts.user_id": "delete",
    "categorias_propias.usuario_id": "delete",
    "contactos.usuario_id": "delete",
    "comentarios_usuario.usuario_id": "delete",
    "novedades_vistas.usuario_id": "delete",
    "solicitudes_soporte.user_id": "delete",
    "solicitudes_soporte.requested_by": "keep",
    "deudas_personales.acreedor_id": "delete",
    "pagos_recurrentes.user_id": "delete",
    "preferencias_usuario.user_id": "delete",
    "sesiones_refresco.user_id": "delete",
    "tokens_cuenta.user_id": "delete",
    "solicitudes_gasto.usuario_id": "delete",
    "notificaciones.usuario_id": "delete",
    "notificaciones.actor_id": "keep",
    // La pertenencia solo se conserva donde quedan datos compartidos.
    "miembros_grupo.usuario_id": "keep",
    "invitaciones_hogar.creada_por": "keep",
    "invitaciones_hogar.usada_por": "keep",
    "grupos_hogar.creado_por": "keep",
    "gastos.pagado_por": "keep",
    "participaciones_gasto.usuario_id": "keep",
    "liquidaciones.de_usuario_id": "keep",
    "liquidaciones.para_usuario_id": "keep",
    "liquidacion_historial.actor_id": "keep",
    "saldos_cruzados.usuario_a_id": "keep",
    "saldos_cruzados.usuario_b_id": "keep",
    "presupuestos.creado_por": "keep",
    "prestamos.prestamista_id": "keep",
    "prestamos.prestatario_id": "keep",
    "prestamos.creado_por": "keep",
    "prestamos.liquidado_por": "keep",
    "abonos_prestamo.pagado_por": "keep",
    "inversiones.creado_por": "keep",
    "aportes_inversion.usuario_id": "keep",
    "rendimientos_inversion.registrado_por": "keep",
    "listas_compras.creado_por": "keep",
    "items_lista_compras.agregado_por": "keep",
    "items_lista_compras.comprado_por": "keep",
    "deudas_hogar.acreedor_id": "keep",
    "deudas_hogar.deudor_id": "keep",
    "deudas_hogar.creado_por": "keep",
    "cobros_deuda_hogar.cobrado_por": "keep",
    "proy_gastos.pagado_por": "keep",
    "proy_liquidaciones.de_usuario_id": "keep",
    "proy_liquidaciones.a_usuario_id": "keep",
    "eventos_dominio.actor_id": "anonymize",
    "audit_logs.actor_id": "anonymize",
};

const GUARDED = [
    ["accounts", "user_id"],
    ["contactos", "usuario_id"],
    ["comentarios_usuario", "usuario_id"],
    ["novedades_vistas", "usuario_id"],
    ["solicitudes_soporte", "user_id"],
    ["pagos_recurrentes", "user_id"],
    ["preferencias_usuario", "user_id"],
    ["sesiones_refresco", "user_id"],
    ["tokens_cuenta", "user_id"],
    ["miembros_grupo", "usuario_id"],
] as const;

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function boot() {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const app = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService: createJwtTokenService(testJwtConfig(), { now: () => new Date() }),
            },
        }),
    );
    return { repos, app, api: fetchApi(app.baseURL) };
}

async function rowsOwnedBy(userId: string): Promise<Record<string, number>> {
    const found: Record<string, number> = {};
    for (const [column, fate] of Object.entries(COLUMNS)) {
        const [table, name] = column.split(".");
        if (fate !== "delete") continue;
        const [{ total }] = await dataSource.query<{ total: string }[]>(
            `SELECT count(*) AS total FROM "${table}" WHERE "${name}" = $1`,
            [userId],
        );
        found[column] = Number(total);
    }
    return found;
}

void test("R27: toda columna que apunta a un usuario está clasificada", async () => {
    await createPostgresBackend(dataSource);
    const referencing = await dataSource.query<{ column: string }[]>(
        `SELECT c.conrelid::regclass::text || '.' || a.attname AS column
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
         WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass`,
    );
    const named = await dataSource.query<{ column: string }[]>(
        `SELECT table_name || '.' || column_name AS column FROM information_schema.columns
         WHERE table_schema = 'public' AND data_type = 'uuid' AND table_name NOT LIKE 'proj\\_%'
           AND column_name !~ 'cuenta' AND column_name ~ '(user|usuario|actor|_por$|acreedor|deudor|prestamista|prestatario)'`,
    );
    const missing = [...referencing, ...named].map((row) => row.column).filter((column) => !(column in COLUMNS));
    assert.deepEqual([...new Set(missing)], []);
});

void test("R7, R9, R10, R14: en PostgreSQL se borra lo privado, lo compartido no se mueve y un fallo revierte todo", async () => {
    const { repos, app, api } = await boot();
    try {
        const world = await deletionWorld(api);
        const { ana, beto } = world;
        // Lo que el recorrido común no deja: un cobro, una notificación recibida, una liquidación y un código vigente.
        const send = async (method: string, path: string, token: string, body: unknown) => {
            const reply = await api(method, path, token, body, { "Idempotency-Key": randomUUID() });
            assert.ok(reply.status < 300, `${path} ${JSON.stringify(reply.body)}`);
        };
        await send("POST", `/deudas-hogar/${world.homeDebt}/cobros`, ana.token, { amountInCents: 100 });
        const vencimiento = await api("PATCH", `/deudas-hogar/${world.homeDebt}/vencimiento`, ana.token, {
            dueDate: world.today,
        });
        assert.equal(vencimiento.status, 200);
        const deps = reminderDeps(repos, { now: () => new Date(`${world.today}T18:00:00Z`) });
        for (const userId of [ana.id, beto.id]) await remindUser(deps, { userId });
        const reminderText = async () =>
            (
                await dataSource.query<{ mensaje: string }[]>(
                    `SELECT mensaje FROM notificaciones WHERE usuario_id = $1 AND fecha_vencimiento IS NOT NULL AND deuda_hogar_id = $2`,
                    [beto.id, world.homeDebt],
                )
            ).map((row) => row.mensaje);
        const [reminded] = await reminderText();
        assert.ok(reminded.includes("a Ana;"));
        await send("POST", `/deudas-hogar/${world.homeDebt}/disputar`, beto.token, { reason: "no cuadra" });
        const settlement = { groupId: world.house, fromUserId: beto.id, toUserId: ana.id, amountInCents: 100 };
        await send("POST", "/liquidaciones", beto.token, settlement);
        await repos.accountTokenRepository.insert(
            newAccountToken({
                id: randomUUID(),
                userId: ana.id,
                purpose: AccountTokenPurpose.RESET_PASSWORD,
                tokenHash: "a".repeat(64),
                email: ana.email,
                now: new Date(),
            }),
        );
        await repos.supportRequestRepository.insert(supportChange(ana.id, 0, beto.id));
        await repos.ownCategoryRepository.save({
            id: randomUUID(),
            userId: ana.id,
            groupId: null,
            base: null,
            name: "Mascotas",
            archivedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        const before = await sharedFigures(api, world);
        const owned = await rowsOwnedBy(ana.id);
        assert.deepEqual(
            Object.entries(owned).filter(([, total]) => total === 0),
            [],
            "cada tabla privada debe tener una fila antes del borrado",
        );

        const original = repos.accountRepository.deleteByUser.bind(repos.accountRepository);
        repos.accountRepository.deleteByUser = () => Promise.reject(new Error("fallo inyectado"));
        assert.equal((await deleteAccount(api, ana)).status, 500);
        repos.accountRepository.deleteByUser = original;
        assert.deepEqual(await rowsOwnedBy(ana.id), owned);
        assert.equal((await api("GET", "/auth/me", ana.token)).status, 200);

        assert.equal((await deleteAccount(api, ana)).status, 204);
        assert.ok(Object.values(await rowsOwnedBy(ana.id)).every((total) => total === 0));
        assert.deepEqual(await sharedFigures(api, world), before);
        assert.deepEqual(await reminderText(), [reminded.replace("a Ana;", "a Usuario eliminado;")]);

        const [user] = await dataSource.query<Record<string, unknown>[]>(
            `SELECT name, email, password_hash, role, deleted_at FROM users WHERE id = $1`,
            [ana.id],
        );
        assert.equal(user.name, "Usuario eliminado");
        assert.equal(user.email, `deleted+${ana.id}@deleted.invalid`);
        assert.equal(await fastPasswordHasher().verify(DELETION_PASSWORD, String(user.password_hash)), false);
        assert.ok(user.deleted_at);
        const events = await dataSource.query<{ grupo_id: string | null; ip: string | null }[]>(
            `SELECT grupo_id, ip FROM eventos_dominio WHERE actor_id = $1`,
            [ana.id],
        );
        assert.ok(events.length > 0);
        assert.ok(events.every((event) => event.grupo_id !== null && event.ip === null));
        const audit = await dataSource.query<{ n: string }[]>(
            `SELECT count(*) AS n FROM audit_logs WHERE actor_id = $1
             AND (ip IS NOT NULL OR sujeto IS NOT NULL OR (grupo_id IS NULL AND (antes IS NOT NULL OR despues IS NOT NULL)))`,
            [ana.id],
        );
        assert.equal(audit[0].n, "0");
        assert.equal((await api("GET", "/auth/me", ana.token)).status, 401);
        assert.equal((await api("GET", "/auth/me", beto.token)).status, 200);
    } finally {
        await app.close();
    }
});

void test("R5, R6: en PostgreSQL dos administradores que se borran a la vez no dejan el hogar sin ninguno", async () => {
    const { repos, app, api } = await boot();
    try {
        const [first, second] = [await signUp(api, "Uno"), await signUp(api, "Dos")];
        for (const member of [first, second]) {
            const user = await repos.userRepository.findById(member.id);
            assert.ok(user);
            await repos.userRepository.save(user.withRole(UserRole.SYSTEM_ADMIN));
        }
        const house = String((await api("POST", "/grupohogares", first.token, { name: "Casa" })).body.id);
        await joinByInvitation(
            (path, body) => api("POST", path, first.token, body),
            (path, body) => api("POST", path, second.token, body),
            house,
            "MEMBER",
            "",
        );
        await api("PATCH", `/grupohogares/${house}/miembros/${second.id}`, first.token, { role: "GROUP_ADMIN" });
        const replies = await Promise.all([deleteAccount(api, first), deleteAccount(api, second)]);
        const statuses = replies.map((reply) => reply.status);
        assert.deepEqual(statuses.sort(), [204, 409], JSON.stringify(replies));
    } finally {
        await app.close();
    }
});

void test("R26: fuera del borrado, eventos y bitácora siguen sin admitir cambios", async () => {
    const { app, api } = await boot();
    try {
        const world = await deletionWorld(api);
        await assert.rejects(dataSource.query(`DELETE FROM eventos_dominio`), /append-only/);
        await assert.rejects(dataSource.query(`UPDATE audit_logs SET ip = NULL`), /append-only/);
        const erasing = async (sql: string, params: unknown[] = []) =>
            dataSource.transaction(async (manager) => {
                await manager.query("SELECT set_config('zephyrus.erasure', 'on', true)");
                await manager.query(sql, params);
            });
        await assert.rejects(erasing(`DELETE FROM eventos_dominio WHERE grupo_id = $1`, [world.house]), /append-only/);
        await assert.rejects(erasing(`DELETE FROM audit_logs`), /append-only/);
        await assert.rejects(erasing(`UPDATE audit_logs SET ocurrido_en = now()`), /append-only/);
        await assert.rejects(erasing(`UPDATE eventos_dominio SET actor_id = gen_random_uuid()`), /append-only/);
    } finally {
        await app.close();
    }
});

void test("R21: PostgreSQL rechaza crear datos privados de una cuenta eliminada, también si el borrado está en curso", async () => {
    const { repos, app, api } = await boot();
    try {
        const world = await deletionWorld(api);
        const account = () =>
            Account.create({ id: randomUUID(), userId: world.ana.id, name: "Tarde", type: AccountType.DEBIT });
        const runner = dataSource.createQueryRunner();
        await runner.startTransaction();
        await runner.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [world.ana.id]);
        await runner.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [world.ana.id]);
        const late = assert.rejects(repos.accountRepository.save(account()), UnauthenticatedError);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await runner.commitTransaction();
        await runner.release();
        await late;
        await assert.rejects(repos.accountRepository.save(account()), UnauthenticatedError);
        // El disparador corre antes que las restricciones: con solo la columna del dueño basta.
        const insert = (table: string, column: string, userId: string) =>
            dataSource.query(`INSERT INTO "${table}" ("${column}") VALUES ($1)`, [userId]);
        for (const [table, column] of GUARDED) {
            await assert.rejects(insert(table, column, world.ana.id), { code: "ZP401" }, table);
            await assert.rejects(insert(table, column, world.beto.id), { code: "23502" }, table);
        }
    } finally {
        await app.close();
    }
});

void test("R26: la migración del borrado sube y baja", async () => {
    const position = migrations.findIndex((migration) => new migration().name === NAME);
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position) });
    await migrateToLatest(previous);
    await previous.destroy();
    const current = await connectTestDataSource({ migrations: migrations.slice(0, position + 1) });
    const columns = () =>
        current.query<unknown[]>(
            `SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'deleted_at'`,
        );
    try {
        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.equal((await columns()).length, 1);
        await current.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, resultado)
             VALUES (gen_random_uuid(), 'auth.account_deleted', 'auth', now(), 'success'),
                    (gen_random_uuid(), 'auth.account_deletion_blocked', 'auth', now(), 'failure')`,
        );
        assert.equal(await revertLastMigration(current), NAME);
        assert.equal((await columns()).length, 0);
        assert.deepEqual(await current.query(`SELECT 1 FROM audit_logs`), []);
        assert.deepEqual(await migrateToLatest(current), [NAME]);
    } finally {
        await current.destroy();
    }
});
