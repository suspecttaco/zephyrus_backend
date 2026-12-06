import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DEMO_FIXTURE_USER_ID } from "../../src/application/request-context.js";
import { SEED_TEST_PASSWORD } from "../support/hasher-support.js";
import { runCli, spawnTs, type RunResult } from "../support/process-helpers.js";
import { connectTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";

const APPLICATION_NAME = "zephyrus-api";

let dataSource: DataSource;

before(async () => {
    dataSource = await connectTestDataSource({ dropSchema: true });
});

after(async () => {
    await dataSource.destroy();
});

async function resetEmpty(): Promise<void> {
    await dataSource.query(`DROP SCHEMA public CASCADE`);
    await dataSource.query(`CREATE SCHEMA public`);
}

const JWT_SECRET = "e2e-jwt-secret-0123456789-abcdefghijklmnopq";

function env(): Record<string, string> {
    return { DATABASE_URL: resolveTestDatabase().url, DATABASE_CONNECT_TIMEOUT_MS: "3000" };
}

function ok(result: RunResult): RunResult {
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    return result;
}

async function startServer() {
    const server = spawnTs("src/server.ts", [], {
        ...env(),
        JWT_SECRET,
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_POOL_MAX: "3",
        PORT: "0",
    });
    const [, port] = await server.waitForOutput(/"event":"server_started".*"port":(\d+)/);
    return { ...server, base: `http://127.0.0.1:${port}` };
}

async function stop(server: Awaited<ReturnType<typeof startServer>>): Promise<void> {
    server.child.kill("SIGTERM");
    assert.equal((await server.exited).code, 0);
}

async function waitForNoConnections(): Promise<void> {
    for (let attempt = 0; attempt < 80; attempt += 1) {
        const rows = await dataSource.query<{ total: string }[]>(
            "SELECT count(*) AS total FROM pg_stat_activity WHERE application_name = $1",
            [APPLICATION_NAME],
        );
        if (Number(rows[0].total) === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail("pool connections remain");
}

void test("sin migrar el servidor sale con 1, sin escuchar y con el mensaje de esquema desactualizado", async () => {
    await resetEmpty();
    const result = await spawnTs("src/server.ts", [], {
        ...env(),
        JWT_SECRET,
        PERSISTENCE_DRIVER: "postgres",
        PORT: "0",
    }).exited;
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout, /server_started/);
    assert.match(
        result.stderr,
        /"event":"server_startup_failed","error":"database schema is not up to date; run the migrate command/,
    );
    const tables = await dataSource.query<unknown[]>(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    assert.deepEqual(tables, []);
    await waitForNoConnections();
});

const JSON_HEADERS = { "content-type": "application/json" };

async function bearer(base: string, credentials: { email: string; password: string }): Promise<string> {
    const login = await fetch(`${base}/api/v1/auth/login`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(credentials),
    });
    assert.equal(login.status, 200);
    return ((await login.json()) as { accessToken: string }).accessToken;
}

void test("migrado pero sin seed no hay usuario demo: se registra uno y sus cuentas le pertenecen", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], env()));
    const server = await startServer();
    const anonymous = await fetch(`${server.base}/api/v1/accounts`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ name: "Efectivo", type: "CASH" }),
    });
    assert.equal(anonymous.status, 401);
    const credentials = { email: "nuevo@example.com", password: "Clave1234", name: "Nuevo" };
    const registered = await fetch(`${server.base}/api/v1/auth/register`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(credentials),
    });
    assert.equal(registered.status, 201);
    const owner = ((await registered.json()) as { user: { id: string } }).user;
    const token = await bearer(server.base, { email: credentials.email, password: credentials.password });
    const created = await fetch(`${server.base}/api/v1/accounts`, {
        method: "POST",
        headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: "Efectivo", type: "CASH" }),
    });
    assert.equal(created.status, 201);
    assert.equal(((await created.json()) as { userId: string }).userId, owner.id);
    await stop(server);
});

void test("migrar, sembrar, crear una cuenta, reiniciar y verla persistida", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], env()));
    ok(await runCli(["seed"], { ...env(), SEED_DEMO_PASSWORD: SEED_TEST_PASSWORD }));
    const demo = { email: "demo@zephyrus.test", password: SEED_TEST_PASSWORD };

    const first = await startServer();
    const authorization = { authorization: `Bearer ${await bearer(first.base, demo)}` };
    const created = await fetch(`${first.base}/api/v1/accounts`, {
        method: "POST",
        headers: { ...JSON_HEADERS, ...authorization },
        body: JSON.stringify({ name: "Efectivo", type: "CASH" }),
    });
    assert.equal(created.status, 201);
    const account = (await created.json()) as { id: string; userId: string; name: string };
    assert.equal(account.userId, DEMO_FIXTURE_USER_ID);
    const listed = (await (await fetch(`${first.base}/api/v1/accounts`, { headers: authorization })).json()) as {
        id: string;
    }[];
    assert.deepEqual(
        listed.map((item) => item.id),
        [account.id],
    );
    await stop(first);

    const second = await startServer();
    const again = (await (
        await fetch(`${second.base}/api/v1/accounts`, {
            headers: { authorization: `Bearer ${await bearer(second.base, demo)}` },
        })
    ).json()) as { id: string; name: string }[];
    assert.deepEqual(
        again.map((item) => [item.id, item.name]),
        [[account.id, "Efectivo"]],
    );
    await stop(second);
    await waitForNoConnections();
});
