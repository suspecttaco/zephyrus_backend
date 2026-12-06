import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import type { LoginAttemptStore } from "../../src/application/login-attempt-store.js";
import { LoginThrottle } from "../../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../../src/application/memory-login-attempt-store.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { FallbackLoginAttemptStore } from "../../src/infrastructure/security/fallback-login-attempt-store.js";
import { RedisLoginAttemptStore } from "../../src/infrastructure/security/redis-login-attempt-store.js";
import { startAuthTestApp } from "../support/auth-app-support.js";
import type { AuthTestApp } from "../support/auth-app-support.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const DEAD_URL = "redis://127.0.0.1:1";
const PASSWORD = "Clave1234";
const WRONG = "Incorrecta99";
const WINDOW_SECONDS = 10;
const CONFIG = { maxAttempts: 5, maxAttemptsPerIp: 20, windowSeconds: WINDOW_SECONDS };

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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let skip: string | false = false;
let handle: Singleton<RedisConnection>;
const touched = new Set<string>();

class RecordingStore implements LoginAttemptStore {
    constructor(private readonly inner: LoginAttemptStore) {}
    read(key: string): ReturnType<LoginAttemptStore["read"]> {
        return this.inner.read(key);
    }
    increment(key: string, windowMs: number): ReturnType<LoginAttemptStore["increment"]> {
        touched.add(key);
        return this.inner.increment(key, windowMs);
    }
    remove(key: string): Promise<void> {
        return this.inner.remove(key);
    }
}

const pttl = async (key: string): Promise<number> =>
    Number(await handle.get().eval("return redis.call('PTTL', KEYS[1])", 1, key));
const exists = async (key: string): Promise<number> =>
    Number(await handle.get().eval("return redis.call('EXISTS', KEYS[1])", 1, key));
const pairKeys = (keys: readonly string[]): string[] => keys.filter((key) => key.startsWith("auth:login:u:"));

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[login-rate-limit.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    await untilUp(handle.get());
});

after(async () => {
    if (skip) return;
    for (const key of touched) await new RedisLoginAttemptStore(handle.get()).remove(key);
    await handle.close();
});

async function withApp(
    throttle: LoginThrottle,
    body: (app: AuthTestApp, email: string) => Promise<void>,
): Promise<void> {
    const app = await startAuthTestApp({ loginThrottle: throttle });
    const email = `${randomUUID().slice(0, 8)}@example.test`;
    try {
        assert.equal((await app.register({ email, password: PASSWORD, name: "Ana" })).status, 201);
        await body(app, email);
    } finally {
        await app.close();
    }
}

void test("con Redis real el bloqueo usa el TTL de la clave, da 429 con Retry-After y se libera al expirar", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const throttle = new LoginThrottle(new RecordingStore(new RedisLoginAttemptStore(handle.get())), CONFIG);
    await withApp(throttle, async (app, email) => {
        const before = new Set(touched);
        for (let i = 0; i < 5; i += 1) assert.equal((await app.login({ email, password: WRONG })).status, 401);
        const [pairKey] = pairKeys([...touched].filter((key) => !before.has(key)));
        assert.ok(pairKey, "clave del par registrada");
        const ttl = await pttl(pairKey);
        assert.ok(ttl > 0 && ttl <= WINDOW_SECONDS * 1000, `pttl ${String(ttl)}`);

        const blocked = await app.login({ email, password: PASSWORD });
        assert.equal(blocked.status, 429);
        const retryAfter = Number(blocked.headers.get("retry-after"));
        assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= WINDOW_SECONDS, String(retryAfter));
        const afterBlocked = await pttl(pairKey);
        assert.ok(afterBlocked <= ttl, "los intentos bloqueados no prolongan la clave");

        await sleep(WINDOW_SECONDS * 1000 + 500);
        assert.equal(await exists(pairKey), 0);
        assert.equal((await app.login({ email, password: PASSWORD })).status, 200);
        assert.equal(await exists(pairKey), 0);
    });
});

void test("con Redis real un login correcto borra la clave del par y reinicia la cuenta de fallos", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const throttle = new LoginThrottle(new RecordingStore(new RedisLoginAttemptStore(handle.get())), CONFIG);
    await withApp(throttle, async (app, email) => {
        const before = new Set(touched);
        for (let i = 0; i < 4; i += 1) assert.equal((await app.login({ email, password: WRONG })).status, 401);
        const [pairKey] = pairKeys([...touched].filter((key) => !before.has(key)));
        assert.equal(await exists(pairKey), 1);
        assert.equal((await app.login({ email, password: PASSWORD })).status, 200);
        assert.equal(await exists(pairKey), 0);
        for (let i = 0; i < 4; i += 1) assert.equal((await app.login({ email, password: WRONG })).status, 401);
    });
});

void test("con Redis caído el login sigue funcionando y el respaldo en memoria sigue contando", async () => {
    const config = loadRedisConfig({ REDIS_URL: DEAD_URL, REDIS_CONNECT_TIMEOUT_MS: "100" });
    if (!config.enabled) throw new Error("dead url must be enabled");
    const dead = createRedisConnection(config);
    const warnings: string[] = [];
    const throttle = new LoginThrottle(
        new FallbackLoginAttemptStore({
            primary: new RedisLoginAttemptStore(dead.get()),
            fallback: new MemoryLoginAttemptStore(),
            isPrimaryUp: () => dead.get().state() === "up",
            warn: (line) => warnings.push(line),
        }),
        CONFIG,
    );
    try {
        await withApp(throttle, async (app, email) => {
            assert.equal((await app.login({ email, password: PASSWORD })).status, 200);
            for (let i = 0; i < 5; i += 1) assert.equal((await app.login({ email, password: WRONG })).status, 401);
            const blocked = await app.login({ email, password: PASSWORD });
            assert.equal(blocked.status, 429);
            assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
        });
        assert.ok(warnings.length >= 1);
    } finally {
        await dead.close();
    }
});
