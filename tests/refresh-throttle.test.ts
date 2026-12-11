import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { RefreshThrottle } from "../src/application/refresh-throttle.js";
import { TooManyAttemptsError } from "../src/domain/errors.js";
import { failingStore, manualClock } from "./support/login-throttle-support.js";

const CONFIG = { maxAttempts: 3, windowSeconds: 60 };
const IP = "203.0.113.7";

function setup() {
    const clock = manualClock();
    const store = new MemoryLoginAttemptStore(clock.now);
    return { clock, store, throttle: new RefreshThrottle(store, CONFIG) };
}

void test("R8: el contador por IP permite hasta el umbral y rechaza con Retry-After al alcanzarlo", async () => {
    const { throttle, clock } = setup();
    await throttle.recordFailure(IP);
    await throttle.recordFailure(IP);
    await throttle.assertAllowed(IP);
    await throttle.recordFailure(IP);
    clock.advance(15_000);
    await assert.rejects(
        () => throttle.assertAllowed(IP),
        (error: unknown) => error instanceof TooManyAttemptsError && error.retryAfterSeconds === 45,
    );
    await throttle.assertAllowed("198.51.100.9");
});

void test("R8: la ventana vence con el reloj inyectado y el contador empieza de cero", async () => {
    const { throttle, clock } = setup();
    for (let index = 0; index < 3; index += 1) await throttle.recordFailure(IP);
    clock.advance(60_000);
    await throttle.assertAllowed(IP);
    await throttle.recordFailure(IP);
    await throttle.assertAllowed(IP);
});

void test("R8: las claves usan el prefijo propio, sin la IP en claro, y no se mezclan con las del login", async () => {
    const { throttle, store } = setup();
    const written: string[] = [];
    const spy = {
        read: (key: string) => store.read(key),
        increment: (key: string, windowMs: number) => {
            written.push(key);
            return store.increment(key, windowMs);
        },
        remove: (key: string) => store.remove(key),
    };
    const tracked = new RefreshThrottle(spy, CONFIG);
    const login = new LoginThrottle(spy, { maxAttempts: 1, maxAttemptsPerIp: 1, windowSeconds: 60 });
    await login.recordFailure("ana@example.test", IP);
    await tracked.assertAllowed(IP);
    await tracked.recordFailure(IP);
    const refreshKeys = written.filter((key) => key.startsWith("auth:refresh:i:"));
    assert.equal(refreshKeys.length, 1);
    assert.ok(!refreshKeys[0].includes(IP));
    assert.equal(written.filter((key) => key.startsWith("auth:login:")).length, 2);
    await throttle.assertAllowed(IP);
    await assert.rejects(() => login.assertAllowed("ana@example.test", IP), TooManyAttemptsError);
});

void test("R8: si el almacen falla el limite falla abierto al leer y al escribir", async () => {
    const throttle = new RefreshThrottle(failingStore(), CONFIG);
    await throttle.assertAllowed(IP);
    await throttle.recordFailure(IP);
});
