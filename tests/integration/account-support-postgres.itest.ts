import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { User } from "../../src/domain/entities/user.js";
import type { AccountRigOptions } from "../support/account-rig.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import {
    defineSupportRequestRepositoryContract,
    supportChange,
} from "../contracts/support-request-repository-contract.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { HOUR, NEW_EMAIL, withSupportWorld } from "../support/account-support-world.js";
import { dormantProjection } from "../support/dormant-projection.js";
import type { SupportWorld } from "../support/account-support-world.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const NAME = "AccountSupport1793788980000";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineSupportRequestRepositoryContract("postgres", () => createPostgresBackend(dataSource));

async function withPostgresWorld(
    run: (world: SupportWorld) => Promise<void>,
    adjust: (repos: ReturnType<typeof createPostgresRepositories>) => void = () => undefined,
): Promise<void> {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    adjust(repos);
    // El arnés está tipado con los adaptadores en memoria; comparten los mismos puertos.
    await withSupportWorld(run, {
        repos: repos as unknown as AccountRigOptions["repos"],
        overrides: dormantProjection(repos),
    });
}

const appliedEvents = async (userId: string): Promise<number> => {
    const [{ total }] = await dataSource.query<{ total: string }[]>(
        `SELECT count(*) AS total FROM eventos_dominio
         WHERE tipo = 'user.support_email_change_applied' AND agregado_id = $1`,
        [userId],
    );
    return Number(total);
};

void test("R19, R21: dos barridos a la vez aplican el cambio una sola vez", () =>
    withPostgresWorld(async ({ rig, ana, scheduled, current, stored, mailsTo }) => {
        const { id } = await scheduled();
        rig.clock.advance(24 * HOUR);
        const processor = rig.processor();
        await Promise.all([processor.sweep(), processor.sweep()]);
        await rig.flush();
        assert.equal((await stored(id)).status, "APPLIED");
        assert.equal((await current(ana)).email.toString(), NEW_EMAIL);
        assert.equal(await appliedEvents(ana.id), 1);
        assert.equal(mailsTo(NEW_EMAIL).filter((mail) => mail.subject.includes("ya usa este correo")).length, 1);
    }));

void test("R21: una renovación de sesión simultánea a la aplicación no deja ninguna sesión viva", () => {
    let onRotate: (() => Promise<void>) | undefined;
    return withPostgresWorld(
        async ({ rig, ana, scheduled }) => {
            const session = await rig.login("ana@example.test");
            await scheduled();
            rig.clock.advance(24 * HOUR);
            let sweeping: Promise<unknown> = Promise.resolve();
            // Ligado fuera de la petición: el barrido no debe heredar la transacción de la rotación.
            const sweepApart = AsyncResource.bind(() => rig.processor().run());
            // El barrido arranca con la rotación a medias y se le da tiempo de chocar con ella.
            onRotate = async () => {
                onRotate = undefined;
                sweeping = sweepApart();
                await new Promise((resolve) => setTimeout(resolve, 200));
            };
            const refreshed = await rig.call("POST", "/auth/refresh-token", {
                refreshToken: session.body.refreshToken,
            });
            await sweeping;
            const [{ live }] = await dataSource.query<{ live: string }[]>(
                `SELECT count(*) AS live FROM sesiones_refresco WHERE user_id = $1 AND revoked_at IS NULL`,
                [ana.id],
            );
            assert.equal(Number(live), 0);
            const next = refreshed.body.refreshToken ?? session.body.refreshToken;
            assert.equal((await rig.call("POST", "/auth/refresh-token", { refreshToken: next })).status, 401);
        },
        (repos) => {
            const sessions = repos.refreshSessionRepository;
            const markUsed = sessions.markUsed.bind(sessions);
            sessions.markUsed = async (id, usedAt) => {
                await markUsed(id, usedAt);
                await onRotate?.();
            };
        },
    );
});

void test("R11: dos solicitudes simultáneas dejan una sola abierta", () =>
    withPostgresWorld(async ({ rig, admin, ana, tokenFor }) => {
        const access = await tokenFor(admin);
        const request = (newEmail: string) =>
            rig.call(
                "POST",
                `/soporte/usuarios/${ana.id}/cambio-correo`,
                { reason: "Motivo de prueba", identityVerified: true, newEmail, currentPassword: "Clave-segura-1" },
                access,
            );
        const replies = await Promise.all([request("uno@example.test"), request("dos@example.test")]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
        assert.equal((await rig.repos.supportRequestRepository.search({ page: 1, limit: 1 })).total, 1);
    }));

void test("R20: si el correo se ocupa entre la comprobación y el guardado, FAILED email_taken sin cambios", () => {
    let blind = false;
    return withPostgresWorld(
        async ({ rig, ana, scheduled, sweep, current, stored }) => {
            const { id } = await scheduled();
            await rig.repos.userRepository.save(
                User.create({ id: randomUUID(), email: NEW_EMAIL, passwordHash: null, name: "Otra" }),
            );
            blind = true;
            rig.clock.advance(24 * HOUR);
            await sweep();
            assert.equal((await stored(id)).status, "FAILED");
            assert.equal((await stored(id)).failureReason, "email_taken");
            assert.equal((await current(ana)).email.toString(), "ana@example.test");
            assert.equal(await appliedEvents(ana.id), 0);
        },
        (repos) => {
            const users = repos.userRepository;
            const findByEmail = users.findByEmail.bind(users);
            users.findByEmail = (email) => (blind ? Promise.resolve(null) : findByEmail(email));
        },
    );
});

void test("R26: borrar la cuenta borra sus solicitudes", () =>
    withPostgresWorld(async ({ rig, ana, scheduled, tokenFor }) => {
        const access = await tokenFor(ana);
        const { id } = await scheduled();
        const reply = await rig.call("POST", "/auth/account-deletion", { currentPassword: "Clave-segura-1" }, access);
        assert.equal(reply.status, 204, JSON.stringify(reply.body));
        assert.equal(await rig.repos.supportRequestRepository.findById(id), null);
    }));

void test("R26: no se puede abrir una solicitud para una cuenta eliminada", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await dataSource.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [DEMO_USER_ID]);
    await assert.rejects(() => repos.supportRequestRepository.insert(supportChange(DEMO_USER_ID, 0, OTHER_USER_ID)));
    assert.equal((await repos.supportRequestRepository.search({ page: 1, limit: 1 })).total, 0);
});

void test("R27: la migración sube, baja borrando sus filas y vuelve a subir", async () => {
    const position = migrations.findIndex((migration) => new migration().name === NAME);
    const current = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position + 1) });
    const tables = () =>
        current.query<unknown[]>(`SELECT 1 FROM information_schema.tables WHERE table_name = 'solicitudes_soporte'`);
    try {
        await migrateToLatest(current);
        assert.equal((await tables()).length, 1);
        await current.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, resultado)
             VALUES (gen_random_uuid(), 'auth.password_changed', 'auth', now(), 'success')`,
        );
        assert.equal(await revertLastMigration(current), NAME);
        assert.equal((await tables()).length, 0);
        assert.deepEqual(await migrateToLatest(current), [NAME]);
    } finally {
        await current.destroy();
    }
});
