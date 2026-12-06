import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryCacheStore } from "../src/infrastructure/cache/memory-cache-store.js";

function build(overrides: { maxEntries?: number; memoryTtlMs?: number; maxTokens?: number } = {}) {
    let now = 1_000;
    const store = new MemoryCacheStore({ maxEntries: 500, memoryTtlMs: 30_000, ...overrides, clock: () => now });
    return {
        store,
        advance: (ms: number) => {
            now += ms;
        },
    };
}

async function guarded(store: MemoryCacheStore, scope = "cat") {
    return { scope, token: await store.token(scope, 600_000) };
}

void test("R5: put y get devuelven el valor hasta que vence el TTL", async () => {
    const { store, advance } = build();
    const guard = await guarded(store);
    assert.equal(await store.put("k", "v", 10_000, guard), true);
    assert.equal(await store.get("k"), "v");
    advance(9_999);
    assert.equal(await store.get("k"), "v");
    advance(1);
    assert.equal(await store.get("k"), undefined);
});

void test("R8: el TTL de memoria acota al de la entrada", async () => {
    const { store, advance } = build({ memoryTtlMs: 2_000 });
    await store.put("k", "v", 60_000, await guarded(store));
    advance(1_999);
    assert.equal(await store.get("k"), "v");
    advance(1);
    assert.equal(await store.get("k"), undefined);
});

void test("R8: un TTL de entrada menor que el de memoria manda", async () => {
    const { store, advance } = build({ memoryTtlMs: 30_000 });
    await store.put("k", "v", 1_000, await guarded(store));
    advance(1_000);
    assert.equal(await store.get("k"), undefined);
});

void test("R8: con 501 inserciones y máximo 500 se desaloja la más antigua y el tamaño no excede", async () => {
    const { store } = build();
    const guard = await guarded(store);
    for (let i = 0; i < 501; i += 1) await store.put(`k${String(i)}`, "v", 10_000, guard);
    assert.equal(store.size, 500);
    assert.equal(store.evictions, 1);
    assert.equal(await store.get("k0"), undefined);
    assert.equal(await store.get("k500"), "v");
});

void test("R8: leer una entrada la refresca y evita su desalojo (LRU)", async () => {
    const { store } = build({ maxEntries: 10 });
    const guard = await guarded(store);
    for (let i = 0; i < 10; i += 1) await store.put(`k${String(i)}`, "v", 10_000, guard);
    await store.get("k0");
    await store.put("nueva", "v", 10_000, guard);
    assert.equal(await store.get("k0"), "v");
    assert.equal(await store.get("k1"), undefined);
});

void test("R8: al llenarse se purgan primero las entradas expiradas sin contarlas como desalojo", async () => {
    const { store, advance } = build({ maxEntries: 10, memoryTtlMs: 1_000 });
    const guard = await guarded(store);
    for (let i = 0; i < 10; i += 1) await store.put(`k${String(i)}`, "v", 1_000, guard);
    advance(1_500);
    await store.put("nueva", "v", 1_000, guard);
    assert.equal(store.evictions, 0);
    assert.equal(store.size, 1);
});

void test("R6: put con el token cambiado devuelve false y no almacena", async () => {
    const { store } = build();
    const guard = await guarded(store);
    await store.bump("cat", 600_000);
    assert.equal(await store.put("k", "v", 10_000, guard), false);
    assert.equal(await store.get("k"), undefined);
});

void test("R6: bump cambia el token del alcance y deja huérfanas las entradas, sin tocar otro alcance", async () => {
    const { store } = build();
    const a = await store.token("exp:a", 600_000);
    const b = await store.token("exp:b", 600_000);
    assert.equal(await store.token("exp:a", 600_000), a);
    await store.bump("exp:a", 600_000);
    const next = await store.token("exp:a", 600_000);
    assert.notEqual(next, a);
    assert.equal(await store.token("exp:b", 600_000), b);
});

void test("R5: un token expirado se reemplaza y no resucita al anterior", async () => {
    const { store, advance } = build();
    const first = await store.token("cat", 1_000);
    advance(1_000);
    assert.notEqual(await store.token("cat", 1_000), first);
});

void test("R8: los tokens también están acotados (desalojar uno equivale a invalidar)", async () => {
    const { store } = build({ maxEntries: 10, maxTokens: 10 });
    const first = await store.token("s0", 600_000);
    for (let i = 1; i <= 10; i += 1) await store.token(`s${String(i)}`, 600_000);
    assert.notEqual(await store.token("s0", 600_000), first);
});
