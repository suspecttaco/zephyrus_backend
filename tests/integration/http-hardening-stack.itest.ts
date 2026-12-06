import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { gzipSync } from "node:zlib";
import type { DataSource } from "typeorm";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { RedisLoginAttemptStore } from "../../src/infrastructure/security/redis-login-attempt-store.js";
import { LoginThrottle } from "../../src/application/login-throttle.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const SMALL_LIMIT = 2048;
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
let running: RunningApp;
let small: RunningApp;

function compose(redis: RedisConnection, bodyLimitBytes?: number): ReturnType<typeof createApp> {
    const repos = createPostgresRepositories(dataSource);
    return createApp({
        computePool: new InlineComputePool(),
        ...repos,
        ...dormantProjection(repos),
        requestLogging: false,
        ...(bodyLimitBytes !== undefined && { bodyLimitBytes }),
        auth: {
            userRepository: repos.userRepository,
            passwordHasher: fastPasswordHasher(),
            tokenService: createJwtTokenService(testJwtConfig(), { now: fakeClock().now }),
            loginThrottle: new LoginThrottle(new RedisLoginAttemptStore(redis), {
                maxAttempts: 5,
                maxAttemptsPerIp: 1000,
                windowSeconds: 10,
            }),
        },
    });
}

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[http-hardening-stack.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    await untilUp(handle.get());
    dataSource = await openTestDataSource();
    running = await serve(compose(handle.get()));
    small = await serve(compose(handle.get(), SMALL_LIMIT));
});

after(async () => {
    if (skip) return;
    await running.close();
    await small.close();
    await dataSource.destroy();
    await handle.close();
});

beforeEach(async () => {
    if (!skip) await resetTables(dataSource);
});

function assertHardened(response: Response, context: string): void {
    assert.equal(response.headers.get("x-powered-by"), null, context);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", context);
    assert.equal(response.headers.get("x-frame-options"), "DENY", context);
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, context);
}

const post = (base: string, body: string | Buffer, headers: Record<string, string> = JSON_HEADERS): Promise<Response> =>
    fetch(`${base}/api/v1/auth/login`, { method: "POST", headers, body });

void test("con Postgres y Redis reales las cabeceras acompañan a 200, 401, 404 y 413", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const registered = await fetch(`${running.baseURL}/api/v1/auth/register`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: "ana@example.com", password: "Clave1234", name: "Ana" }),
    });
    assert.equal(registered.status, 201);
    const { accessToken } = (await registered.json()) as { accessToken: string };
    const cases: [string, number, Response][] = [
        ["health", 200, await fetch(`${running.baseURL}/api/v1/health`)],
        ["me sin token", 401, await fetch(`${running.baseURL}/api/v1/auth/me`)],
        [
            "ruta inexistente",
            404,
            await fetch(`${running.baseURL}/api/v1/nada`, { headers: { authorization: `Bearer ${accessToken}` } }),
        ],
        ["cuerpo grande", 413, await post(running.baseURL, JSON.stringify({ pad: "a".repeat(102_400) }))],
    ];
    for (const [name, status, response] of cases) {
        assert.equal(response.status, status, name);
        assertHardened(response, name);
    }
});

void test("413 con gzip inflado, chunked y bodyLimitBytes pequeño sobre sockets reales", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const inflated = JSON.stringify({ pad: "a".repeat(1_048_576) });
    const gzipped = await post(running.baseURL, gzipSync(inflated), { ...JSON_HEADERS, "content-encoding": "gzip" });
    assert.equal(gzipped.status, 413);
    assertHardened(gzipped, "gzip");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (let i = 0; i < 12; i += 1)
                controller.enqueue(encoder.encode(i === 0 ? '{"pad":"' : "a".repeat(10_000)));
            controller.enqueue(encoder.encode('"}'));
            controller.close();
        },
    });
    const chunked = await fetch(`${running.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: stream,
        duplex: "half",
    });
    assert.equal(chunked.status, 413);

    const smallOver = await post(small.baseURL, JSON.stringify({ pad: "a".repeat(SMALL_LIMIT) }));
    assert.equal(smallOver.status, 413);
    assert.deepEqual(await smallOver.json(), {
        error: { code: "payload_too_large", message: "The request body is too large." },
    });
    const defaultApp = await post(running.baseURL, JSON.stringify({ pad: "a".repeat(SMALL_LIMIT) }));
    assert.equal(defaultApp.status, 400);
});

void test("el freno de login de la app compuesta usa Redis real y devuelve 429 con Retry-After", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const email = `${Date.now().toString(36)}@example.test`;
    await fetch(`${running.baseURL}/api/v1/auth/register`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ email, password: "Clave1234", name: "Ana" }),
    });
    const attempt = (): Promise<Response> => post(running.baseURL, JSON.stringify({ email, password: "Mala12345" }));
    for (let i = 0; i < 5; i += 1) assert.equal((await attempt()).status, 401);
    const blocked = await attempt();
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
    assertHardened(blocked, "429");
});
