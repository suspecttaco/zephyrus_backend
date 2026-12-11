import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { DEFAULT_SESSION_CONFIG } from "../../src/application/session-config.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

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
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 900 }), { now: clock.now });
    const running = await serve(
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
                sessions: { config: DEFAULT_SESSION_CONFIG },
            },
        }),
    );
    const post = (path: string, body: unknown) =>
        fetch(`${running.baseURL}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    const signUp = async () => {
        const response = await post("/api/v1/auth/register", {
            email: "ana-sesion@example.test",
            password: "Clave1234",
            name: "Ana",
        });
        assert.equal(response.status, 201);
        return (await response.json()) as { refreshToken: string; user: { id: string } };
    };
    return { repos, clock, running, post, signUp };
}

const count = async (sql: string, params: unknown[] = []): Promise<number> => {
    const [row] = await dataSource.query<{ count: string }[]>(sql, params);
    return Number(row.count);
};

void test("R2: sobre Postgres renovar rota el token, guarda solo hashes y la familia crece en una fila por rotacion", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        const response = await app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken });
        assert.equal(response.status, 200);
        const renewed = (await response.json()) as { refreshToken: string };
        assert.notEqual(renewed.refreshToken, first.refreshToken);
        const rows = await dataSource.query<{ used_at: Date | null; parent_id: string | null }[]>(
            `SELECT used_at, parent_id FROM sesiones_refresco ORDER BY created_at, used_at NULLS LAST`,
        );
        assert.equal(rows.length, 2);
        assert.equal(rows.filter((row) => row.used_at === null).length, 1);
        const dump = JSON.stringify(await dataSource.query(`SELECT * FROM sesiones_refresco`));
        assert.ok(!dump.includes(first.refreshToken) && !dump.includes(renewed.refreshToken));
    } finally {
        await app.running.close();
    }
});

void test("R5: sobre Postgres el reuso fuera de gracia revoca la familia entera y deja un evento de auditoria", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        const second = (await (
            await app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken })
        ).json()) as { refreshToken: string };
        app.clock.advance(60);
        assert.equal((await app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken })).status, 401);
        assert.equal((await app.post("/api/v1/auth/refresh-token", { refreshToken: second.refreshToken })).status, 401);
        assert.equal(await count(`SELECT count(*) FROM sesiones_refresco WHERE revoked_reason = 'reuse'`), 2);
        assert.equal(await count(`SELECT count(*) FROM audit_logs WHERE accion = 'auth.refresh_reuse_detected'`), 1);
    } finally {
        await app.running.close();
    }
});

void test("R6: dos renovaciones simultaneas con el mismo token dan un 200 y un 409 y dejan una sola hoja viva", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        const statuses = (
            await Promise.all(
                Array.from({ length: 6 }, () =>
                    app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken }),
                ),
            )
        ).map((response) => response.status);
        assert.equal(statuses.filter((status) => status === 200).length, 1, statuses.join());
        assert.equal(statuses.filter((status) => status === 409).length, 5, statuses.join());
        assert.equal(
            await count(`SELECT count(*) FROM sesiones_refresco WHERE used_at IS NULL AND revoked_at IS NULL`),
            1,
        );
        assert.equal(await count(`SELECT count(*) FROM sesiones_refresco`), 2);
    } finally {
        await app.running.close();
    }
});

void test("R11: borrar al usuario en la base elimina en cascada sus sesiones y el token deja de renovar", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        await dataSource.query(`DELETE FROM users WHERE id = $1`, [first.user.id]);
        assert.equal(await count(`SELECT count(*) FROM sesiones_refresco`), 0);
        assert.equal((await app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken })).status, 401);
    } finally {
        await app.running.close();
    }
});

void test("R7: sobre Postgres revocar la sesion y repetir es idempotente (204) y la renovacion posterior da 401", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        assert.equal(
            (await app.post("/api/v1/auth/refresh-token/revoke", { refreshToken: first.refreshToken })).status,
            204,
        );
        assert.equal(
            (await app.post("/api/v1/auth/refresh-token/revoke", { refreshToken: first.refreshToken })).status,
            204,
        );
        assert.equal((await app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken })).status, 401);
        assert.equal(await count(`SELECT count(*) FROM sesiones_refresco WHERE revoked_reason = 'logout'`), 1);
    } finally {
        await app.running.close();
    }
});
