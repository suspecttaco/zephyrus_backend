import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import type { DataSource } from "typeorm";
import { MemoryTokenRevocationStore } from "../../src/application/memory-token-revocation-store.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { FailOpenTokenRevocationStore } from "../../src/infrastructure/security/fail-open-token-revocation-store.js";
import { RedisTokenRevocationStore } from "../../src/infrastructure/security/redis-token-revocation-store.js";
import { createApp } from "../../src/presentation/app.js";
import { captureConsole, fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { SENTINELS, captureSentinelRun } from "../support/log-sentinels.js";
import { openTestDataSource, resetTables, resolveTestDatabase } from "./postgres-test-support.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const DEAD_URL = "redis://127.0.0.1:1";
const JSON_HEADERS = { "content-type": "application/json" };

function reachable(url: string): Promise<boolean> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve) => {
        const socket = connect({ host: hostname, port: Number(port || 6379) });
        const finish = (ok: boolean): void => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(1000, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

async function untilUp(connection: RedisConnection): Promise<void> {
    const deadline = Date.now() + 5000;
    while (connection.state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

let skip: string | false = false;
let dataSource: DataSource;
let handle: Singleton<RedisConnection>;

function compose(source: DataSource, revocations?: FailOpenTokenRevocationStore): ReturnType<typeof createApp> {
    const repos = createPostgresRepositories(source);
    return createApp({
        computePool: new InlineComputePool(),
        ...repos,
        ...dormantProjection(repos),
        requestLogging: true,
        auth: {
            userRepository: repos.userRepository,
            passwordHasher: fastPasswordHasher(),
            tokenService: createJwtTokenService(testJwtConfig(), { now: fakeClock().now }),
            ...(revocations && { tokenRevocations: revocations }),
        },
    });
}

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[json-logging.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    await untilUp(handle.get());
    dataSource = await openTestDataSource();
});

after(async () => {
    if (skip) return;
    await dataSource.destroy();
    await handle.close();
});

beforeEach(async () => {
    if (!skip) await resetTables(dataSource);
});

const jsonLines = (output: string): Record<string, unknown>[] =>
    output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);

void test("con Redis inaccesible la línea de revocación lleva el requestId de la petición que la provocó", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const deadConfig = loadRedisConfig({ REDIS_URL: DEAD_URL, REDIS_CONNECT_TIMEOUT_MS: "100" });
    assert.ok(deadConfig.enabled);
    const dead = createRedisConnection(deadConfig);
    const store = new FailOpenTokenRevocationStore({
        primary: new RedisTokenRevocationStore(dead.get()),
        local: new MemoryTokenRevocationStore(),
        isPrimaryUp: () => dead.get().state() === "up",
        warn: (line) => {
            console.warn(line);
        },
    });
    const running: RunningApp = await serve(compose(dataSource, store));
    const capture = captureConsole();
    try {
        const registered = await fetch(`${running.baseURL}/api/v1/auth/register`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ email: "log@example.com", password: "Clave1234", name: "Ana" }),
        });
        const { accessToken } = (await registered.json()) as { accessToken: string };
        const response = await fetch(`${running.baseURL}/api/v1/auth/me`, {
            headers: { authorization: `Bearer ${accessToken}`, "x-request-id": "itest-correlacion-01" },
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("x-request-id"), "itest-correlacion-01");
        await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
        capture.restore();
        await running.close();
        await dead.close();
    }
    const entries = jsonLines(capture.output());
    const unavailable = entries.filter((entry) => entry.event === "token_revocation_unavailable");
    assert.equal(unavailable.length, 1);
    assert.equal(unavailable[0].level, "warn");
    const request = entries.find((entry) => entry.event === "http_request" && entry.path === "/api/v1/auth/me");
    assert.equal(request?.requestId, "itest-correlacion-01");
    assert.equal(unavailable[0].requestId, "itest-correlacion-01");
});

void test("un error real de Postgres sale como http_error sin la cadena de conexión ni pila, con el mismo requestId", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const broken = await openTestDataSource();
    const running = await serve(compose(broken));
    const capture = captureConsole();
    let status: number;
    try {
        await broken.destroy();
        const response = await fetch(`${running.baseURL}/api/v1/auth/login`, {
            method: "POST",
            headers: { ...JSON_HEADERS, "x-request-id": "itest-error-5xx-01" },
            body: JSON.stringify({ email: "nadie@example.com", password: "Clave1234" }),
        });
        status = response.status;
        await response.arrayBuffer();
        await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
        capture.restore();
        await running.close();
    }
    assert.ok(status >= 500, String(status));
    const entries = jsonLines(capture.output());
    const failures = entries.filter((entry) => entry.event === "http_error");
    assert.equal(failures.length, 1);
    assert.equal(failures[0].requestId, "itest-error-5xx-01");
    assert.equal(failures[0].level, "error");
    const url = new URL(resolveTestDatabase().url);
    for (const secret of [decodeURIComponent(url.password), `${url.username}:${url.password}@`]) {
        if (secret.length > 0) assert.ok(!capture.output().includes(secret), "cadena de conexión");
    }
    assert.doesNotMatch(capture.output(), /\n\s+at /);
});

void test("con Postgres y Redis reales el recorrido de centinelas no escribe ninguno", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    const redis = createRedisConnection(config);
    await untilUp(redis.get());
    const store = new FailOpenTokenRevocationStore({
        primary: new RedisTokenRevocationStore(redis.get()),
        local: new MemoryTokenRevocationStore(),
        isPrimaryUp: () => redis.get().state() === "up",
    });
    const { output, accessToken } = await captureSentinelRun(async () => serve(compose(dataSource, store)));
    await redis.close();
    assert.ok(jsonLines(output).length >= 10);
    for (const [name, sentinel] of Object.entries(SENTINELS)) assert.ok(!output.includes(sentinel), name);
    assert.ok(!output.includes(accessToken));
    const url = new URL(resolveTestDatabase().url);
    assert.ok(!output.includes(decodeURIComponent(url.password)));
});
