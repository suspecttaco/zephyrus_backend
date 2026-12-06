import { test } from "node:test";
import assert from "node:assert/strict";
import { createSingleton } from "../src/infrastructure/connections/singleton.js";

function counting() {
    const state = { created: 0, disposed: [] as object[] };
    const handle = createSingleton({
        name: "widget",
        create: () => {
            state.created += 1;
            return { id: state.created };
        },
        dispose: (instance) => {
            state.disposed.push(instance);
            return Promise.resolve();
        },
    });
    return { state, handle };
}

void test("la instancia se crea de forma perezosa y peek no la crea", () => {
    const { state, handle } = counting();
    assert.equal(state.created, 0);
    assert.equal(handle.peek(), undefined);
    assert.equal(state.created, 0);
    const instance = handle.get();
    assert.equal(handle.peek(), instance);
    assert.equal(state.created, 1);
});

void test("muchas llamadas a get devuelven la misma referencia con una sola creación", () => {
    const { state, handle } = counting();
    const first = handle.get();
    for (let i = 0; i < 20; i += 1) assert.equal(handle.get(), first);
    assert.equal(state.created, 1);
});

void test("dos manejadores independientes producen instancias distintas", () => {
    const a = counting().handle;
    const b = counting().handle;
    assert.notEqual(a.get(), b.get());
});

void test("close libera una vez, es idempotente y en paralelo devuelve la misma promesa", async () => {
    const { state, handle } = counting();
    const instance = handle.get();
    const first = handle.close();
    const second = handle.close();
    assert.equal(first, second);
    await first;
    await handle.close();
    assert.deepEqual(state.disposed, [instance]);
});

void test("close sin instancia creada no libera nada", async () => {
    const { state, handle } = counting();
    await handle.close();
    assert.deepEqual(state.disposed, []);
});

void test("get después de close lanza un error que nombra el singleton", async () => {
    const { handle } = counting();
    handle.get();
    await handle.close();
    assert.throws(() => handle.get(), /widget singleton is closed/);
});

void test("un create que lanza no se memoiza y el siguiente get reintenta", () => {
    let attempts = 0;
    const handle = createSingleton({
        name: "flaky",
        create: () => {
            attempts += 1;
            if (attempts === 1) throw new Error("boom");
            return { attempts };
        },
        dispose: () => Promise.resolve(),
    });
    assert.throws(() => handle.get(), /boom/);
    assert.deepEqual(handle.get(), { attempts: 2 });
});

void test("resetForTests cierra la instancia vigente y permite crear otra", async () => {
    const { state, handle } = counting();
    const first = handle.get();
    await handle.resetForTests();
    assert.deepEqual(state.disposed, [first]);
    const second = handle.get();
    assert.notEqual(second, first);
    assert.equal(state.created, 2);
});
