import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { TooManyAttemptsError } from "../src/domain/errors.js";
import { errorToResponse } from "../src/presentation/http.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { failingStore, manualClock } from "./support/login-throttle-support.js";

const CONFIG = { maxAttempts: 3, maxAttemptsPerIp: 5, windowSeconds: 60 };
const EMAIL = "ana@example.test";
const IP = "203.0.113.7";

function setup() {
    const clock = manualClock();
    const store = new MemoryLoginAttemptStore(clock.now);
    return { clock, store, throttle: new LoginThrottle(store, CONFIG) };
}

async function failTimes(throttle: LoginThrottle, email: string, ip: string, times: number): Promise<void> {
    for (let i = 0; i < times; i += 1) await throttle.recordFailure(email, ip);
}

void test("bajo el umbral se permite y al alcanzarlo por (correo, IP) se rechaza", async () => {
    const { throttle } = setup();
    await failTimes(throttle, EMAIL, IP, 2);
    await throttle.assertAllowed(EMAIL, IP);
    await throttle.recordFailure(EMAIL, IP);
    await assert.rejects(throttle.assertAllowed(EMAIL, IP), TooManyAttemptsError);
});

void test("el mismo correo desde otra IP no queda bloqueado", async () => {
    const { throttle } = setup();
    await failTimes(throttle, EMAIL, IP, 3);
    await throttle.assertAllowed(EMAIL, "198.51.100.9");
});

void test("otro correo desde la misma IP se bloquea solo al alcanzar el umbral por IP", async () => {
    const { throttle } = setup();
    for (let i = 0; i < 4; i += 1) await throttle.recordFailure(`user${String(i)}@example.test`, IP);
    await throttle.assertAllowed("fresh@example.test", IP);
    await throttle.recordFailure("user4@example.test", IP);
    await assert.rejects(throttle.assertAllowed("fresh@example.test", IP), TooManyAttemptsError);
});

void test("la ventana expira y el contador se reinicia con tiempo simulado", async () => {
    const { clock, throttle } = setup();
    await failTimes(throttle, EMAIL, IP, 3);
    await assert.rejects(throttle.assertAllowed(EMAIL, IP), TooManyAttemptsError);
    clock.advance(60_000);
    await throttle.assertAllowed(EMAIL, IP);
    await failTimes(throttle, EMAIL, IP, 2);
    await throttle.assertAllowed(EMAIL, IP);
});

void test("la ventana queda anclada al primer fallo", async () => {
    const { clock, throttle } = setup();
    await throttle.recordFailure(EMAIL, IP);
    clock.advance(59_000);
    await failTimes(throttle, EMAIL, IP, 2);
    clock.advance(1_000);
    await throttle.assertAllowed(EMAIL, IP);
});

async function retryAfter(throttle: LoginThrottle): Promise<number> {
    try {
        await throttle.assertAllowed(EMAIL, IP);
    } catch (error) {
        assert.ok(error instanceof TooManyAttemptsError);
        return error.retryAfterSeconds;
    }
    throw new Error("se esperaba un bloqueo");
}

void test("Retry-After es entero, decrece con el tiempo y queda entre 1 y la ventana", async () => {
    const { clock, throttle } = setup();
    await failTimes(throttle, EMAIL, IP, 3);
    assert.equal(await retryAfter(throttle), 60);
    clock.advance(10_500);
    assert.equal(await retryAfter(throttle), 50);
    clock.advance(49_100);
    assert.equal(await retryAfter(throttle), 1);
});

void test("con ambos contadores bloqueando se devuelve el mayor tiempo restante", async () => {
    const { clock, throttle } = setup();
    for (let i = 0; i < 4; i += 1) await throttle.recordFailure(`other${String(i)}@example.test`, IP);
    clock.advance(30_000);
    await failTimes(throttle, EMAIL, IP, 3);
    assert.equal(await retryAfter(throttle), 60);
    clock.advance(1_000);
    assert.equal(await retryAfter(throttle), 59);
});

void test("reset borra solo el contador (correo, IP) y no el de la IP", async () => {
    const { store, throttle } = setup();
    await failTimes(throttle, EMAIL, IP, 2);
    await throttle.reset(EMAIL, IP);
    const keys = [...(store as unknown as { entries: Map<string, { count: number }> }).entries];
    assert.equal(keys.length, 1);
    assert.ok(keys[0][0].startsWith("auth:login:i:"));
    assert.equal(keys[0][1].count, 2);
});

void test("las claves llevan prefijo y no contienen el correo ni la IP", async () => {
    const { store, throttle } = setup();
    await throttle.recordFailure(EMAIL, IP);
    const keys = [...(store as unknown as { entries: Map<string, unknown> }).entries.keys()];
    assert.equal(keys.length, 2);
    for (const key of keys) {
        assert.match(key, /^auth:login:[ui]:[0-9a-f]{24}$/);
        assert.ok(!key.includes("ana") && !key.includes(IP));
    }
});

void test("un almacén que falla no aborta ni bloquea el login", async () => {
    const throttle = new LoginThrottle(failingStore(), CONFIG);
    await throttle.assertAllowed(EMAIL, IP);
    await throttle.recordFailure(EMAIL, IP);
    await throttle.reset(EMAIL, IP);
});

void test("errorToResponse mapea TooManyAttemptsError a 429 con Retry-After y sin details", () => {
    const { status, body, headers } = errorToResponse(new TooManyAttemptsError(42));
    assert.equal(status, 429);
    assert.deepEqual(body, {
        error: { code: "too_many_requests", message: "Too many login attempts. Try again later." },
    });
    assert.deepEqual(headers, { "Retry-After": "42" });
});

void test("los demás errores no llevan cabeceras adicionales", () => {
    assert.equal(errorToResponse(new Error("boom")).headers, undefined);
});
