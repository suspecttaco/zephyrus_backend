import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import { MemoryTokenRevocationStore } from "../../src/application/memory-token-revocation-store.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { FailOpenTokenRevocationStore } from "../../src/infrastructure/security/fail-open-token-revocation-store.js";
import { RedisTokenRevocationStore } from "../../src/infrastructure/security/redis-token-revocation-store.js";
import { readJson } from "../helpers.js";
import { startAuthTestApp } from "../support/auth-app-support.js";
import type { AuthTestApp } from "../support/auth-app-support.js";
import { tokenIdOf } from "../support/auth-support.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const DEAD_URL = "redis://127.0.0.1:1";
const PASSWORD = "Clave1234";
const TOLERANCE_SECONDS = 5;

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
const keyOf = (jti: string): string => `auth:revoked:${jti}`;

let skip: string | false = false;
let handle: Singleton<RedisConnection>;
const probe = {
    pttl: async (key: string): Promise<number> =>
        Number(await handle.get().eval("return redis.call('PTTL', KEYS[1])", 1, key)),
    get: async (key: string): Promise<unknown> => handle.get().eval("return redis.call('GET', KEYS[1])", 1, key),
    exists: async (key: string): Promise<number> =>
        Number(await handle.get().eval("return redis.call('EXISTS', KEYS[1])", 1, key)),
    del: async (key: string): Promise<void> => {
        await handle.get().eval("return redis.call('DEL', KEYS[1])", 1, key);
    },
};
const created: string[] = [];

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[token-revocation.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    await untilUp(handle.get());
});

after(async () => {
    if (skip) return;
    for (const jti of created) await probe.del(keyOf(jti));
    await handle.close();
});

async function withApp(
    revocations: FailOpenTokenRevocationStore | RedisTokenRevocationStore,
    body: (app: AuthTestApp) => Promise<void>,
): Promise<void> {
    const app = await startAuthTestApp({ tokenRevocations: revocations, jwtClockToleranceSeconds: TOLERANCE_SECONDS });
    try {
        await body(app);
    } finally {
        await app.close();
    }
}

async function signUp(app: AuthTestApp): Promise<string> {
    const response = await app.register({
        email: `${randomUUID().slice(0, 8)}@example.test`,
        password: PASSWORD,
        name: "Ana",
    });
    assert.equal(response.status, 201);
    const token = (await readJson(response)).accessToken as string;
    created.push(tokenIdOf(token));
    return token;
}

void test("la clave auth:revoked:<jti> lleva PTTL igual a la vida restante y expira de verdad", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const store = new RedisTokenRevocationStore(handle.get());
    const jti = randomUUID();
    created.push(jti);
    await store.revoke(jti, 700);
    assert.equal(await store.isRevoked(jti), true);
    const pttl = await probe.pttl(keyOf(jti));
    assert.ok(pttl > 300 && pttl <= 700, `pttl ${String(pttl)}`);
    assert.equal(await probe.get(keyOf(jti)), "1");
    await sleep(900);
    assert.equal(await store.isRevoked(jti), false);
    assert.equal(await probe.pttl(keyOf(jti)), -2);
});

void test("NX conserva la primera revocacion: repetir con otro TTL no lo cambia", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const store = new RedisTokenRevocationStore(handle.get());
    const jti = randomUUID();
    created.push(jti);
    await store.revoke(jti, 5000);
    await store.revoke(jti, 600_000);
    const pttl = await probe.pttl(keyOf(jti));
    assert.ok(pttl > 0 && pttl <= 5000, `pttl ${String(pttl)}`);
});

void test("una consulta de un jti desconocido es false y no crea claves", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const jti = randomUUID();
    assert.equal(await new RedisTokenRevocationStore(handle.get()).isRevoked(jti), false);
    assert.equal(await probe.exists(keyOf(jti)), 0);
});

void test("app con Redis real: logout 204, me 401, logout 204 y dos logouts simultaneos", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const store = new FailOpenTokenRevocationStore({
        primary: new RedisTokenRevocationStore(handle.get()),
        local: new MemoryTokenRevocationStore(),
        isPrimaryUp: () => handle.get().state() === "up",
        warn: (line) => assert.fail(`aviso inesperado: ${line}`),
    });
    await withApp(store, async (app) => {
        const token = await signUp(app);
        assert.equal((await app.me(token)).status, 200);
        assert.equal((await app.logout(token)).status, 204);
        assert.equal((await app.me(token)).status, 401);
        assert.equal((await app.logout(token)).status, 204);
        const pttl = await probe.pttl(keyOf(tokenIdOf(token)));
        const expected = (900 + TOLERANCE_SECONDS) * 1000;
        assert.ok(pttl > expected - 5000 && pttl <= expected, `pttl ${String(pttl)} esperado ${String(expected)}`);

        const other = await signUp(app);
        const responses = await Promise.all([app.logout(other), app.logout(other)]);
        assert.deepEqual(
            responses.map((response) => response.status),
            [204, 204],
        );
        assert.equal((await app.me(other)).status, 401);
        assert.ok((await probe.pttl(keyOf(tokenIdOf(other)))) > 0);
    });
});

void test("otro token del mismo usuario no se ve afectado por el logout en Redis real", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const store = new RedisTokenRevocationStore(handle.get());
    await withApp(store, async (app) => {
        const email = `${randomUUID().slice(0, 8)}@example.test`;
        const registered = await app.register({ email, password: PASSWORD, name: "Ana" });
        const first = (await readJson(registered)).accessToken as string;
        const login = await app.login({ email, password: PASSWORD });
        const second = (await readJson(login)).accessToken as string;
        created.push(tokenIdOf(first), tokenIdOf(second));
        assert.equal((await app.logout(first)).status, 204);
        assert.equal((await app.me(first)).status, 401);
        assert.equal((await app.me(second)).status, 200);
    });
});

void test("con Redis inaccesible (puerto cerrado) la API es fail-open, avisa y el logout sigue dando 204", async () => {
    const config = loadRedisConfig({ REDIS_URL: DEAD_URL, REDIS_CONNECT_TIMEOUT_MS: "100" });
    if (!config.enabled) throw new Error("dead url must be enabled");
    const dead = createRedisConnection(config);
    const lines: string[] = [];
    const store = new FailOpenTokenRevocationStore({
        primary: new RedisTokenRevocationStore(dead.get()),
        local: new MemoryTokenRevocationStore(),
        isPrimaryUp: () => dead.get().state() === "up",
        warn: (line) => lines.push(line),
    });
    try {
        await withApp(store, async (app) => {
            const token = await signUp(app);
            assert.equal((await app.me(token)).status, 200);
            assert.equal((await app.logout(token)).status, 204);
            assert.equal((await app.me(token)).status, 401);
            assert.equal((await app.logout(token)).status, 204);
            const entries = lines.map((line) => JSON.parse(line) as Record<string, string>);
            assert.deepEqual(
                entries.map((entry) => [entry.event, entry.operation, entry.reason]),
                [
                    ["token_revocation_unavailable", "check", "down"],
                    ["token_revocation_unavailable", "revoke", "down"],
                    ["token_revocation_unavailable", "revoke", "down"],
                ],
            );
            const output = lines.join("\n");
            assert.ok(!output.includes(token) && !output.includes(tokenIdOf(token)));
        });
    } finally {
        await dead.close();
    }
});
