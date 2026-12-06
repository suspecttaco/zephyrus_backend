import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DEMO_FIXTURE_USER_ID } from "../../src/application/request-context.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { DEMO_ADMIN_USER_ID, seedDevelopmentData } from "../../src/infrastructure/seed/development-seed.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { defineAuthHttpContract } from "../contracts/auth-http-contract.js";
import { fastPasswordHasher, seedInputs, SEED_TEST_PASSWORD } from "../support/hasher-support.js";
import { createPostgresBackend, openTestDataSource, resetTables } from "./postgres-test-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let running: RunningApp;

before(async () => {
    dataSource = await openTestDataSource();
    repos = createPostgresRepositories(dataSource);
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        ...dormantProjection(repos),
        requestLogging: false,
        auth: {
            userRepository: repos.userRepository,
            passwordHasher: fastPasswordHasher(),
            tokenService: createJwtTokenService(testJwtConfig(), { now: fakeClock().now }),
        },
    });
    running = await serve(app);
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

beforeEach(async () => {
    await resetTables(dataSource);
});

async function login(email: string, password: string): Promise<string> {
    const response = await fetch(`${running.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200);
    return ((await response.json()) as { accessToken: string }).accessToken;
}

async function me(token: string): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(`${running.baseURL}/api/v1/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

void test("los usuarios del seed inician sesión y me devuelve su rol", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const demo = await me(await login("demo@zephyrus.test", SEED_TEST_PASSWORD));
    assert.equal(demo.status, 200);
    assert.deepEqual([demo.body.id, demo.body.role], [DEMO_FIXTURE_USER_ID, "MEMBER"]);
    const admin = await me(await login("admin@zephyrus.test", SEED_TEST_PASSWORD));
    assert.deepEqual([admin.body.id, admin.body.role], [DEMO_ADMIN_USER_ID, "HOUSEHOLD_ADMIN"]);
});

void test("la fila guardada empieza por $2b$ y un cambio de rol en la base se ve en la misma petición", async () => {
    const response = await fetch(`${running.baseURL}/api/v1/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "ana@example.com", password: "Clave1234", name: "Ana" }),
    });
    assert.equal(response.status, 201);
    const { accessToken } = (await response.json()) as { accessToken: string };
    const rows = await dataSource.query<{ password_hash: string }[]>("SELECT password_hash FROM users");
    assert.match(rows[0]?.password_hash ?? "", /^\$2b\$/);

    assert.equal((await me(accessToken)).body.role, "MEMBER");
    await dataSource.query("UPDATE users SET role = 'HOUSEHOLD_ADMIN' WHERE email = 'ana@example.com'");
    assert.equal((await me(accessToken)).body.role, "HOUSEHOLD_ADMIN");
    await dataSource.query("DELETE FROM users");
    assert.equal((await me(accessToken)).status, 401);
});

defineAuthHttpContract(
    "postgres",
    () => createPostgresBackend(dataSource),
    async (_backend, userId) => {
        await dataSource.query("DELETE FROM users WHERE id = $1", [userId]);
    },
);
