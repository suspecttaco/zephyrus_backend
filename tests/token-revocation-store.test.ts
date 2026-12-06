import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import { manualClock } from "./support/login-throttle-support.js";

void test("memoria: un identificador desconocido no esta revocado", async () => {
    const store = new MemoryTokenRevocationStore(manualClock().now);
    assert.equal(await store.isRevoked("desconocido"), false);
});

void test("memoria: la revocacion vale hasta el instante exacto de expiracion", async () => {
    const clock = manualClock();
    const store = new MemoryTokenRevocationStore(clock.now);
    await store.revoke("a", 1000);
    assert.equal(await store.isRevoked("a"), true);
    clock.advance(999);
    assert.equal(await store.isRevoked("a"), true);
    clock.advance(1);
    assert.equal(await store.isRevoked("a"), false);
    assert.equal(store.size, 0);
});

void test("memoria: revocar de nuevo no acorta ni alarga la primera revocacion vigente", async () => {
    const clock = manualClock();
    const store = new MemoryTokenRevocationStore(clock.now);
    await store.revoke("a", 1000);
    clock.advance(500);
    await store.revoke("a", 5000);
    clock.advance(500);
    assert.equal(await store.isRevoked("a"), false);
});

void test("memoria: una revocacion vencida se puede volver a registrar", async () => {
    const clock = manualClock();
    const store = new MemoryTokenRevocationStore(clock.now);
    await store.revoke("a", 100);
    clock.advance(200);
    await store.revoke("a", 1000);
    assert.equal(await store.isRevoked("a"), true);
});

void test("memoria: al insertar 10 001 revocaciones el tamano no excede 10 000 y cae la mas antigua", async () => {
    const clock = manualClock();
    const store = new MemoryTokenRevocationStore(clock.now);
    for (let i = 0; i < 10_001; i += 1) await store.revoke(`t${String(i)}`, 60_000);
    assert.equal(store.size, 10_000);
    assert.equal(await store.isRevoked("t0"), false);
    assert.equal(await store.isRevoked("t10000"), true);
});

void test("memoria: al llenarse se purgan primero las revocaciones vencidas", async () => {
    const clock = manualClock();
    const store = new MemoryTokenRevocationStore(clock.now, 3);
    await store.revoke("old1", 1000);
    await store.revoke("old2", 1000);
    clock.advance(1500);
    await store.revoke("young", 60_000);
    await store.revoke("new", 60_000);
    assert.equal(store.size, 2);
    assert.equal(await store.isRevoked("young"), true);
    assert.equal(await store.isRevoked("new"), true);
});
