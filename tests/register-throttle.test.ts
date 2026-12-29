import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { RegisterThrottle, registerThrottleSource } from "../src/application/register-throttle.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadUsageLimitsConfig } from "../src/infrastructure/security/usage-limits-config.js";
import { startTestApp } from "./helpers.js";

const HOUR_MS = 3_600_000;

function clocked(maxPerIpHour: number, maxPerIpDay: number) {
    let now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const store = new MemoryLoginAttemptStore(() => now);
    return {
        throttle: new RegisterThrottle(store, { maxPerIpHour, maxPerIpDay }),
        advance: (ms: number) => {
            now += ms;
        },
    };
}

void test("N99 R9: frena por hora y por dia sin gastar el dia en los rechazos de la hora", async () => {
    const { throttle, advance } = clocked(2, 3);
    assert.equal(await throttle.consume("a"), 0);
    assert.equal(await throttle.consume("a"), 0);
    assert.equal(await throttle.consume("a"), 3600);
    assert.equal(await throttle.consume("b"), 0);
    advance(HOUR_MS);
    assert.equal(await throttle.consume("a"), 0);
    assert.equal(await throttle.consume("a"), 23 * 3600);
});

void test("N99 R9: rotar direcciones dentro de un /64 no abre un cupo nuevo", async () => {
    const throttle = new RegisterThrottle(new MemoryLoginAttemptStore(), { maxPerIpHour: 1, maxPerIpDay: 30 });
    assert.equal(await throttle.consume("2001:db8:1:2::1"), 0);
    assert.ok((await throttle.consume("2001:0DB8:0001:0002:ffff:eeee:dddd:cccc")) > 0);
    assert.equal(await throttle.consume("2001:db8:1:3::1"), 0);

    assert.equal(registerThrottleSource("::1"), "0:0:0:0::/64");
    assert.equal(registerThrottleSource("fe80::1%eth0"), "fe80:0:0:0::/64");
    assert.equal(registerThrottleSource("2001:db8::192.0.2.1"), "2001:db8:0:0::/64");
    assert.equal(registerThrottleSource("::ffff:192.0.2.7"), "192.0.2.7");
    assert.equal(registerThrottleSource("::ffff:c000:207"), "192.0.2.7");
    assert.equal(registerThrottleSource("203.0.113.9"), "203.0.113.9");
    assert.equal(registerThrottleSource("unknown"), "unknown");
});

void test("N99 R11: 0 desactiva cada ventana y un almacen caido deja pasar", async () => {
    const { throttle } = clocked(0, 0);
    for (let i = 0; i < 100; i += 1) assert.equal(await throttle.consume("a"), 0);
    const down = () => Promise.reject(new Error("store down"));
    const failing = new RegisterThrottle({ increment: down, read: down, remove: down });
    assert.equal(await failing.consume("a"), 0);
});

void test("N99 R9: el registro frenado responde 429 con Retry-After sin crear la cuenta", async () => {
    const app = await startTestApp({
        registerThrottle: new RegisterThrottle(new MemoryLoginAttemptStore(), { maxPerIpHour: 1, maxPerIpDay: 30 }),
    });
    const register = (email: string) =>
        fetch(`${app.baseURL}/api/v1/auth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, password: "una-clave-larga-1", name: "Ana" }),
        });
    try {
        assert.equal((await fetch(`${app.baseURL}/api/v1/auth/register`, { method: "POST" })).status, 400);
        assert.equal((await register("ana@example.test")).status, 201);
        const over = await register("beto@example.test");
        assert.equal(over.status, 429);
        assert.ok(Number(over.headers.get("retry-after")) > 0);
        assert.equal(((await over.json()) as { error: { code: string } }).error.code, "too_many_requests");
        assert.equal(await app.repos.userRepository.findByEmail("beto@example.test"), null);
    } finally {
        await app.close();
    }
});

void test("N99 R11: valores por defecto, 0 y valores invalidos de la configuracion", () => {
    assert.deepEqual(loadUsageLimitsConfig({}), {
        writeQuotaPerDay: 500,
        register: { maxPerIpHour: 10, maxPerIpDay: 30 },
        invitation: { maxPerUser: 20, maxPerIp: 60 },
    });
    assert.equal(loadUsageLimitsConfig({ USER_WRITE_QUOTA_PER_DAY: "0" }).writeQuotaPerDay, 0);
    for (const name of [
        "USER_WRITE_QUOTA_PER_DAY",
        "REGISTER_RATE_LIMIT_IP_HOUR",
        "REGISTER_RATE_LIMIT_IP_DAY",
        "INVITATION_RATE_LIMIT_USER_HOUR",
        "INVITATION_RATE_LIMIT_IP_HOUR",
    ]) {
        for (const value of ["-1", "abc", "1.5"]) {
            assert.throws(() => loadUsageLimitsConfig({ [name]: value }), ConfigError, `${name}=${value}`);
        }
    }
});
