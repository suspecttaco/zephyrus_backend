import { test } from "node:test";
import assert from "node:assert/strict";
import { hitRatio, newCounters, originOfKey } from "../src/infrastructure/cache/cache-stats.js";

void test("R4: sin lecturas el ratio es null y no NaN", () => {
    assert.equal(hitRatio({ hits: 0, misses: 0 }), null);
});

void test("R4: tres aciertos y un fallo dan 0.75", () => {
    assert.equal(hitRatio({ hits: 3, misses: 1 }), 0.75);
});

void test("R4: el ratio se redondea a cuatro decimales", () => {
    assert.equal(hitRatio({ hits: 1, misses: 2 }), 0.3333);
    assert.equal(hitRatio({ hits: 2, misses: 1 }), 0.6667);
});

void test("R4: solo aciertos dan 1 y solo fallos dan 0", () => {
    assert.equal(hitRatio({ hits: 7, misses: 0 }), 1);
    assert.equal(hitRatio({ hits: 0, misses: 7 }), 0);
});

void test("R3: el origen sale del prefijo del token dentro de la clave", () => {
    assert.equal(originOfKey("cache:v1:expense:g1:r-5:abc"), "redis");
    assert.equal(originOfKey("cache:v1:expense:g1:m-5:abc"), "memory");
    assert.equal(originOfKey("cache:v1:expense:g1:sin-origen:abc"), "memory");
});

void test("R3: los contadores nuevos parten de cero por origen", () => {
    assert.deepEqual(newCounters(), {
        hits: 0,
        misses: 0,
        bypass: 0,
        errors: 0,
        redis: { hits: 0, misses: 0 },
        memory: { hits: 0, misses: 0 },
    });
});
