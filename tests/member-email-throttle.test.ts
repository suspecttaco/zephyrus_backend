import { test } from "node:test";
import assert from "node:assert/strict";
import type { LoginAttemptStore } from "../src/application/login-attempt-store.js";
import { MemberEmailThrottle } from "../src/application/member-email-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";

function fixture(): { throttle: MemberEmailThrottle; advance: (ms: number) => void } {
    let now = 1_000_000;
    return {
        throttle: new MemberEmailThrottle(new MemoryLoginAttemptStore(() => now)),
        advance: (ms) => {
            now += ms;
        },
    };
}

void test("permite 20 altas por hora y solicitante y rechaza la 21 hasta que pasa la ventana", async () => {
    const { throttle, advance } = fixture();
    for (let attempt = 1; attempt <= 20; attempt += 1)
        assert.equal(await throttle.consume("ana", `10.0.0.${String(attempt)}`), 0, String(attempt));
    assert.equal(await throttle.consume("ana", "10.0.1.1"), 3600);
    assert.equal(await throttle.consume("beto", "10.0.1.2"), 0);
    advance(3_599_000);
    assert.equal(await throttle.consume("ana", "10.0.1.3"), 1);
    advance(1000);
    assert.equal(await throttle.consume("ana", "10.0.1.4"), 0);
});

void test("permite 60 altas por hora e IP aunque cambie el solicitante y rechaza la 61", async () => {
    const { throttle } = fixture();
    for (let attempt = 1; attempt <= 60; attempt += 1)
        assert.equal(await throttle.consume(`user-${String(attempt)}`, "10.0.0.1"), 0, String(attempt));
    assert.equal(await throttle.consume("otra", "10.0.0.1"), 3600);
    assert.equal(await throttle.consume("otra", "10.0.0.2"), 0);
});

void test("un fallo del almacén de intentos deja pasar", async () => {
    const down = (): Promise<never> => Promise.reject(new Error("store down"));
    const store: LoginAttemptStore = { read: down, increment: down, remove: down };
    assert.equal(await new MemberEmailThrottle(store).consume("ana", "10.0.0.1"), 0);
});
