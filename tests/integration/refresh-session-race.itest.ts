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

for (const size of [2, 10]) {
    void test(`R6: ${String(size)} renovaciones simultaneas con el mismo token dan un 200 y el resto 409 sobre PostgreSQL`, async () => {
        const app = await boot();
        try {
            const first = await app.signUp();
            const statuses = (
                await Promise.all(
                    Array.from({ length: size }, () =>
                        app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken }),
                    ),
                )
            ).map((response) => response.status);
            assert.equal(statuses.filter((status) => status === 200).length, 1, statuses.join());
            assert.equal(statuses.filter((status) => status === 409).length, size - 1, statuses.join());
            assert.equal(await count(`SELECT count(*) FROM sesiones_refresco`), 2);
            assert.equal(await count(`SELECT count(*) FROM sesiones_refresco WHERE revoked_at IS NOT NULL`), 0);
            assert.equal(await count(`SELECT count(*) FROM audit_logs WHERE accion LIKE 'auth.refresh_%'`), 0);
        } finally {
            await app.running.close();
        }
    });
}

void test("R6: tras perder la carrera, el token ganador sigue renovando y el perdedor fuera de la gracia revoca la familia", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        const replies = await Promise.all(
            [0, 1, 2].map(() => app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken })),
        );
        const winner = replies.find((reply) => reply.status === 200);
        assert.ok(winner);
        const next = (await winner.json()) as { refreshToken: string };
        assert.equal((await app.post("/api/v1/auth/refresh-token", { refreshToken: next.refreshToken })).status, 200);
        app.clock.advance(60);
        assert.equal((await app.post("/api/v1/auth/refresh-token", { refreshToken: first.refreshToken })).status, 401);
        assert.equal((await count(`SELECT count(*) FROM sesiones_refresco WHERE revoked_reason = 'reuse'`)) > 0, true);
        assert.equal(await count(`SELECT count(*) FROM sesiones_refresco WHERE revoked_at IS NULL`), 0);
    } finally {
        await app.running.close();
    }
});

void test("R6: el indice unico sobre parent_id impide dos hijos del mismo padre aunque se salte el bloqueo de fila", async () => {
    const app = await boot();
    try {
        const first = await app.signUp();
        const [root] = await dataSource.query<{ id: string; family_id: string; user_id: string }[]>(
            `SELECT id, family_id, user_id FROM sesiones_refresco`,
        );
        const insertChild = (hash: string) =>
            dataSource.query(
                `INSERT INTO sesiones_refresco (id, family_id, user_id, token_hash, created_at, expires_at, family_started_at, parent_id, access_token_id, access_expires_at)
                 SELECT gen_random_uuid(), family_id, user_id, $1, now(), now() + interval '1 day', family_started_at, id, gen_random_uuid(), now()
                 FROM sesiones_refresco WHERE id = $2`,
                [hash, root.id],
            );
        const results = await Promise.allSettled([insertChild("a".repeat(64)), insertChild("b".repeat(64))]);
        assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
        assert.ok(first.refreshToken);
    } finally {
        await app.running.close();
    }
});
