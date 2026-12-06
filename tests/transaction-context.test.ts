import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { DataSource, EntityManager } from "typeorm";
import { TransactionContext } from "../src/infrastructure/postgres/transaction-context.js";

const defaultManager = { name: "default" } as unknown as EntityManager;
const first = { name: "first" } as unknown as EntityManager;
const second = { name: "second" } as unknown as EntityManager;
const dataSource = { manager: defaultManager } as unknown as DataSource;

void test("fuera de runWith se usa el manager del DataSource", () => {
    const context = new TransactionContext(dataSource);
    assert.equal(context.manager, defaultManager);
    assert.equal(context.active, false);
});

void test("dentro de runWith se usa el manager de la transacción, también tras await", async () => {
    const context = new TransactionContext(dataSource);
    await context.runWith(first, async () => {
        assert.equal(context.manager, first);
        assert.equal(context.active, true);
        await nextTurn();
        assert.equal(context.manager, first);
    });
    assert.equal(context.manager, defaultManager);
    assert.equal(context.active, false);
});

void test("transacciones concurrentes no se cruzan", async () => {
    const context = new TransactionContext(dataSource);
    const seen = await Promise.all([
        context.runWith(first, async () => {
            await nextTurn();
            return context.manager;
        }),
        context.runWith(second, async () => {
            await nextTurn();
            await nextTurn();
            return context.manager;
        }),
    ]);
    assert.deepEqual(seen, [first, second]);
});
