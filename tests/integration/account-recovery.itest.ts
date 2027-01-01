import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createApp } from "../../src/presentation/app.js";
import { defineAccountTokenRepositoryContract } from "../contracts/account-token-repository-contract.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const LATEST = "ReleaseNoteNotifications1793789400000";
const PENDING = [
    "AccountRecovery1793788440000",
    "AccountChangeCode1793788500000",
    "AccountDeletion1793788560000",
    "SpanishMovementDescriptions1793788620000",
    "InstallmentsCycleStart1793788680000",
    "InstallmentPostingDate1793788740000",
    "GoogleSignIn1793788800000",
    "SystemAdminRole1793788860000",
    "CreateUserFeedback1793788920000",
    "AccountSupport1793788980000",
    "CreateHouseholdInvitations1793789040000",
    "PaymentReminders1793789100000",
    "EditableCategories1793789160000",
    "InstallmentPurchaseEdit1793789220000",
    "CreateReleaseNotes1793789280000",
    "LoadReleaseNotesHistory1793789340000",
    LATEST,
];

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineAccountTokenRepositoryContract("postgres", () => createPostgresBackend(dataSource));

void test("R12: sin Redis y tras reiniciar, el access token anterior al cambio de contraseña se rechaza", async () => {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 900 }), { now: clock.now });
    const boot = () =>
        serve(
            createApp({
                computePool: new InlineComputePool(),
                ...repos,
                ...dormantProjection(repos),
                requestLogging: false,
                auth: {
                    userRepository: repos.userRepository,
                    passwordHasher: fastPasswordHasher(),
                    tokenService,
                    now: clock.now,
                },
            }),
        );
    const post = (base: string, path: string, body: unknown, token?: string) =>
        fetch(`${base}/api/v1${path}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
    const me = (base: string, token: string) =>
        fetch(`${base}/api/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } });

    let running = await boot();
    const registered = await post(running.baseURL, "/auth/register", {
        email: "ana-cuenta@example.test",
        password: "Clave1234",
        name: "Ana",
    });
    const first = (await registered.json()) as { accessToken: string };
    const second = (await (
        await post(running.baseURL, "/auth/login", { email: "ana-cuenta@example.test", password: "Clave1234" })
    ).json()) as { accessToken: string };
    clock.advance(2);
    const changed = await post(
        running.baseURL,
        "/auth/password",
        { currentPassword: "Clave1234", newPassword: "Clave5678" },
        second.accessToken,
    );
    assert.equal(changed.status, 200);
    const fresh = (await changed.json()) as { accessToken: string };
    await running.close();

    running = await boot();
    try {
        assert.equal((await me(running.baseURL, first.accessToken)).status, 401);
        assert.equal((await me(running.baseURL, second.accessToken)).status, 401);
        assert.equal((await me(running.baseURL, fresh.accessToken)).status, 200);
    } finally {
        await running.close();
    }
});

void test("R26: la migración deja las cuentas previas sin verificar y con sus sesiones, y se revierte", async () => {
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, -17) });
    await migrateToLatest(previous);
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES ('55555555-5555-4555-8555-555555555555', 'previa@example.test', 'h', 'P', 'MEMBER', now())`,
    );
    await previous.query(
        `INSERT INTO sesiones_refresco (id, family_id, user_id, token_hash, created_at, expires_at, family_started_at,
            access_token_id, access_expires_at)
         VALUES (gen_random_uuid(), gen_random_uuid(), '55555555-5555-4555-8555-555555555555', repeat('a', 64), now(),
            now() + interval '1 day', now(), gen_random_uuid(), now() + interval '1 hour')`,
    );
    await previous.destroy();

    const current = await connectTestDataSource();
    try {
        assert.deepEqual(await migrateToLatest(current), PENDING);
        const [row] = await current.query<Record<string, unknown>[]>(
            `SELECT email_verified_at, credentials_changed_at FROM users`,
        );
        assert.deepEqual(row, { email_verified_at: null, credentials_changed_at: null });
        const [session] = await current.query<{ revoked_at: Date | null }[]>(
            `SELECT revoked_at FROM sesiones_refresco`,
        );
        assert.equal(session.revoked_at, null);
        await current.query(`UPDATE sesiones_refresco SET revoked_at = now(), revoked_reason = 'password_reset'`);
        await current.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, resultado)
             VALUES (gen_random_uuid(), 'auth.password_changed', 'auth', now(), 'success')`,
        );
        assert.equal(await revertLastMigration(current), LATEST);
        assert.equal(await revertLastMigration(current), "LoadReleaseNotesHistory1793789340000");
        assert.equal(await revertLastMigration(current), "CreateReleaseNotes1793789280000");
        assert.equal(await revertLastMigration(current), "InstallmentPurchaseEdit1793789220000");
        assert.equal(await revertLastMigration(current), "EditableCategories1793789160000");
        assert.equal(await revertLastMigration(current), "PaymentReminders1793789100000");
        assert.equal(await revertLastMigration(current), "CreateHouseholdInvitations1793789040000");
        assert.equal(await revertLastMigration(current), "AccountSupport1793788980000");
        assert.equal(await revertLastMigration(current), "CreateUserFeedback1793788920000");
        assert.equal(await revertLastMigration(current), "SystemAdminRole1793788860000");
        assert.equal(await revertLastMigration(current), "GoogleSignIn1793788800000");
        assert.equal(await revertLastMigration(current), "InstallmentPostingDate1793788740000");
        assert.equal(await revertLastMigration(current), "InstallmentsCycleStart1793788680000");
        assert.equal(await revertLastMigration(current), "SpanishMovementDescriptions1793788620000");
        assert.equal(await revertLastMigration(current), "AccountDeletion1793788560000");
        assert.equal(await revertLastMigration(current), "AccountChangeCode1793788500000");
        assert.equal(await revertLastMigration(current), "AccountRecovery1793788440000");
        const columns = await current.query<unknown[]>(
            `SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'email_verified_at'`,
        );
        assert.equal(columns.length, 0);
        assert.deepEqual(await migrateToLatest(current), PENDING);
    } finally {
        await current.destroy();
    }
});

void test("N86 R23: la migración de los códigos sube y baja conservando los enlaces vigentes", async () => {
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, -16) });
    await migrateToLatest(previous);
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES ('55555555-5555-4555-8555-555555555555', 'previa@example.test', 'h', 'P', 'MEMBER', now())`,
    );
    await previous.query(
        `INSERT INTO tokens_cuenta (id, user_id, purpose, token_hash, email, created_at, expires_at)
         VALUES (gen_random_uuid(), '55555555-5555-4555-8555-555555555555', 'reset_password', repeat('a', 64),
            'previa@example.test', now(), now() + interval '30 minutes')`,
    );
    await previous.destroy();

    const current = await connectTestDataSource({ migrations: migrations.slice(0, -15) });
    const links = () =>
        current.query<{ purpose: string; used_at: Date | null }[]>(`SELECT purpose, used_at FROM tokens_cuenta`);
    try {
        assert.deepEqual(await migrateToLatest(current), ["AccountChangeCode1793788500000"]);
        assert.deepEqual(await links(), [{ purpose: "reset_password", used_at: null }]);
        await current.query(
            `INSERT INTO tokens_cuenta (id, user_id, purpose, token_hash, email, created_at, expires_at)
             VALUES (gen_random_uuid(), '55555555-5555-4555-8555-555555555555', 'change_email', repeat('b', 64),
                'previa@example.test', now(), now() + interval '10 minutes')`,
        );
        await current.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, resultado)
             VALUES (gen_random_uuid(), 'auth.change_code_requested', 'auth', now(), 'success'),
                    (gen_random_uuid(), 'auth.change_code_rejected', 'auth', now(), 'failure')`,
        );
        assert.equal(await revertLastMigration(current), "AccountChangeCode1793788500000");
        assert.deepEqual(await links(), [{ purpose: "reset_password", used_at: null }]);
        assert.deepEqual(await current.query(`SELECT 1 FROM audit_logs`), []);
        assert.deepEqual(await migrateToLatest(current), ["AccountChangeCode1793788500000"]);
    } finally {
        await current.destroy();
    }
});
