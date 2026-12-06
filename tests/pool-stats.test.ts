import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createPoolStatsReader } from "../src/infrastructure/postgres/pool-stats.js";
import { createPersistence } from "../src/infrastructure/persistence.js";

class FakePool extends EventEmitter {
    totalCount = 0;
    idleCount = 0;
    waitingCount = 0;
}

void test("R5: las estadisticas reflejan total, idle y waiting del pool en el instante de la lectura", () => {
    const pool = new FakePool();
    const read = createPoolStatsReader(pool, 10);
    pool.totalCount = 4;
    pool.idleCount = 1;
    pool.waitingCount = 3;
    assert.deepEqual(read(), { max: 10, total: 4, idle: 1, waiting: 3, errors: 0 });
    pool.totalCount = 2;
    pool.idleCount = 2;
    pool.waitingCount = 0;
    assert.deepEqual(read(), { max: 10, total: 2, idle: 2, waiting: 0, errors: 0 });
});

void test("R5: cada evento error del pool incrementa errors sin lanzar", () => {
    const pool = new FakePool();
    const read = createPoolStatsReader(pool, 10);
    pool.emit("error", new Error("connection reset"));
    pool.emit("error", new Error("connection reset"));
    assert.equal(read()?.errors, 2);
});

void test("R5: con el pool lleno y gente esperando se cumplen idle <= total <= max y waiting >= 0", () => {
    const pool = new FakePool();
    const read = createPoolStatsReader(pool, 5);
    pool.totalCount = 5;
    pool.idleCount = 0;
    pool.waitingCount = 40;
    const stats = read();
    assert.ok(stats);
    assert.ok(stats.idle <= stats.total && stats.total <= stats.max);
    assert.ok(stats.waiting >= 0);
});

void test("R5: un waiting negativo del pool se normaliza a 0", () => {
    const pool = new FakePool();
    pool.totalCount = 1;
    pool.waitingCount = -1;
    assert.equal(createPoolStatsReader(pool, 5)()?.waiting, 0);
});

void test("R5: si el driver no expone el pool la lectura es null", () => {
    assert.equal(createPoolStatsReader(undefined, 10)(), null);
    assert.equal(createPoolStatsReader({ on: () => undefined }, 10)(), null);
});

void test("R5: con el driver en memoria poolStats devuelve null", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    assert.equal(persistence.poolStats(), null);
});
