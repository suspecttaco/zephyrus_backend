import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import { FailOpenTokenRevocationStore } from "../src/infrastructure/security/fail-open-token-revocation-store.js";
import { RedisTokenRevocationStore } from "../src/infrastructure/security/redis-token-revocation-store.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import { fakeRevocationRedis } from "./support/fake-revocation-redis.js";
import type { FakeRevocationRedis } from "./support/fake-revocation-redis.js";
import { readJson } from "./helpers.js";

const PASSWORD = "Clave1234";

interface Harness {
    app: AuthTestApp;
    redis: FakeRevocationRedis;
    lines: string[];
}

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
    const redis = fakeRevocationRedis();
    const lines: string[] = [];
    const app = await startAuthTestApp({
        tokenRevocations: new FailOpenTokenRevocationStore({
            primary: new RedisTokenRevocationStore(redis),
            local: new MemoryTokenRevocationStore(),
            isPrimaryUp: () => redis.state() === "up",
            warn: (line) => lines.push(line),
        }),
    });
    try {
        await body({ app, redis, lines });
    } finally {
        await app.close();
    }
}

async function signUp(app: AuthTestApp, email = "ana@example.com"): Promise<string> {
    const response = await app.register({ email, password: PASSWORD, name: "Ana" });
    assert.equal(response.status, 201);
    return (await readJson(response)).accessToken as string;
}

function events(lines: string[]): Record<string, unknown>[] {
    return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

void test("con Redis sano el logout revoca en Redis y no escribe en el log", async () => {
    await withHarness(async ({ app, redis, lines }) => {
        const token = await signUp(app);
        assert.equal((await app.logout(token)).status, 204);
        assert.equal(redis.keys.size, 1);
        assert.match([...redis.keys.keys()][0], /^auth:revoked:[0-9a-f-]{36}$/);
        assert.equal((await app.me(token)).status, 401);
        assert.deepEqual(lines, []);
    });
});

void test("con Redis caido las rutas autenticadas siguen respondiendo y se avisa una sola vez", async () => {
    await withHarness(async ({ app, redis, lines }) => {
        const token = await signUp(app);
        redis.up = false;
        for (let i = 0; i < 4; i += 1) assert.equal((await app.me(token)).status, 200);
        const checks = events(lines);
        assert.equal(checks.length, 1);
        assert.equal(checks[0].event, "token_revocation_unavailable");
        assert.equal(checks[0].operation, "check");
        assert.equal(checks[0].reason, "down");
    });
});

void test("el logout con Redis caido da 204, avisa y la revocacion es efectiva en el proceso", async () => {
    await withHarness(async ({ app, redis, lines }) => {
        const token = await signUp(app);
        redis.up = false;
        assert.equal((await app.logout(token)).status, 204);
        const [revoke] = events(lines);
        assert.equal(revoke.operation, "revoke");
        assert.equal(revoke.event, "token_revocation_unavailable");
        assert.equal((await app.me(token)).status, 401);
        assert.equal((await app.logout(token)).status, 204);
    });
});

void test("la revocacion hecha durante la caida sigue rechazando al recuperar Redis y se avisa de la recuperacion", async () => {
    await withHarness(async ({ app, redis, lines }) => {
        const token = await signUp(app);
        const other = await signUp(app, "luis@example.com");
        redis.up = false;
        await app.logout(token);
        redis.up = true;
        assert.equal((await app.me(token)).status, 401);
        assert.equal((await app.me(other)).status, 200);
        assert.equal(redis.keys.size, 0);
        assert.deepEqual(
            events(lines).map((entry) => entry.event),
            ["token_revocation_unavailable", "token_revocation_recovered"],
        );
    });
});

void test("un fallo de Redis a mitad de la prueba (tiempo agotado) es fail-open con motivo timeout", async () => {
    await withHarness(async ({ app, redis, lines }) => {
        const token = await signUp(app);
        redis.failure = new Error("redis eval timed out");
        assert.equal((await app.me(token)).status, 200);
        assert.equal((await app.logout(token)).status, 204);
        assert.deepEqual(
            events(lines).map((entry) => [entry.operation, entry.reason]),
            [
                ["check", "timeout"],
                ["revoke", "timeout"],
            ],
        );
        redis.failure = undefined;
        assert.equal((await app.me(token)).status, 401);
    });
});

void test("ningun log contiene el token, el jti, el sub ni el correo", async () => {
    await withHarness(async ({ app, redis, lines }) => {
        const token = await signUp(app);
        const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as {
            jti: string;
            sub: string;
        };
        redis.up = false;
        await app.me(token);
        await app.logout(token);
        redis.up = true;
        await app.me(token);
        const output = lines.join("\n");
        for (const secret of [token, payload.jti, payload.sub, "ana@example.com"]) assert.ok(!output.includes(secret));
    });
});
