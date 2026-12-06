import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CacheAwareUnitOfWork } from "../src/infrastructure/cache/cache-aware-unit-of-work.js";
import type { CacheInvalidator } from "../src/infrastructure/cache/cache-invalidator.js";
import { TxScope } from "../src/infrastructure/cache/tx-scope.js";
import { buildHarness, newExpense, PAGE } from "./support/cache-harness.js";

const GROUP = randomUUID();

void test("R4/R7: las lecturas dentro de run pasan directo y no leen ni escriben la caché", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    const writesBefore = h.redis?.sets.length ?? 0;
    await h.unitOfWork.run(async () => {
        await repo.search({ ...PAGE, groupId: GROUP });
        await repo.search({ ...PAGE, groupId: GROUP });
    });
    assert.equal(h.expenses.calls.search, 3);
    assert.equal(h.redis?.sets.length, writesBefore);
    assert.equal(h.layer.stats().bypass, 2);
});

void test("R7: una transacción que confirma deja el listado fresco al terminar", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    await h.unitOfWork.run(async () => {
        await repo.save(newExpense(GROUP, "a"));
        await repo.save(newExpense(GROUP, "b"));
    });
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP })).total, 2);
});

void test("R7: la invalidación ocurre una sola vez al cierre y no por escritura", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    const bumpsBefore = h.redis?.scripts.filter((script) => script === "bump").length ?? 0;
    await h.unitOfWork.run(async () => {
        await repo.save(newExpense(GROUP));
        await repo.save(newExpense(GROUP));
        assert.equal(h.redis?.scripts.filter((script) => script === "bump").length, bumpsBefore);
    });
    // Un alcance por listado (exp:) y otro por reportes (rep:), cada uno una sola vez.
    assert.equal(h.redis?.scripts.filter((script) => script === "bump").length, bumpsBefore + 2);
});

void test("R7: un rollback invalida de más y la lectura posterior coincide con la base", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    await repo.save(newExpense(GROUP, "previo"));
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP })).total, 1);
    await assert.rejects(
        () =>
            h.unitOfWork.run(async () => {
                await repo.save(newExpense(GROUP, "no confirmado"));
                throw new Error("falla a mitad");
            }),
        /falla a mitad/,
    );
    const page = await repo.search({ ...PAGE, groupId: GROUP });
    assert.deepEqual(
        page.items.map((item) => item.description),
        ["previo"],
    );
    assert.equal(h.expenses.calls.search, 2);
});

void test("R7: run anidado delega y solo el cierre exterior invalida", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    const bumps = () => h.redis?.scripts.filter((script) => script === "bump").length ?? 0;
    const before = bumps();
    await h.unitOfWork.run(async () => {
        await h.unitOfWork.run(async () => {
            await repo.save(newExpense(GROUP));
        });
        assert.equal(bumps(), before);
    });
    assert.equal(bumps(), before + 2);
});

void test("R7: quien escribió ve datos frescos en su siguiente lectura aunque otra petición haya cacheado antes", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP })).total, 0);
    await h.unitOfWork.run(() => repo.save(newExpense(GROUP)));
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP })).total, 1);
});

void test("R4/R7: una lectura concurrente a mitad de la transacción no deja datos no confirmados en la caché", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let midway!: () => void;
    const reached = new Promise<void>((resolve) => {
        midway = resolve;
    });
    const transaction = h.unitOfWork
        .run(async () => {
            await repo.save(newExpense(GROUP, "no confirmado"));
            midway();
            await gate;
            throw new Error("rollback");
        })
        .catch(() => undefined);
    await reached;
    await repo.search({ ...PAGE, groupId: GROUP });
    release();
    await transaction;
    const page = await repo.search({ ...PAGE, groupId: GROUP });
    assert.equal(page.total, 0);
    assert.deepEqual(page.items, []);
});

void test("R7: otra transacción concurrente no hereda el estado de la primera", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    const other = randomUUID();
    await repo.search({ ...PAGE, groupId: other });
    await Promise.all([
        h.unitOfWork.run(() => repo.save(newExpense(GROUP))),
        h.unitOfWork.run(() => repo.save(newExpense(GROUP))),
    ]);
    await repo.search({ ...PAGE, groupId: other });
    assert.equal(h.expenses.calls.search, 1);
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP })).total, 2);
});

void test("R6: afterCommit delega en la UoW interior: tras confirmar si, tras revertir no", async () => {
    const h = buildHarness();
    const seen: string[] = [];
    await h.unitOfWork.run(() => {
        h.unitOfWork.afterCommit?.(() => seen.push("hook"));
        seen.push("cuerpo");
        return Promise.resolve();
    });
    assert.deepEqual(seen, ["cuerpo", "hook"]);
    await assert.rejects(() =>
        h.unitOfWork.run(() => {
            h.unitOfWork.afterCommit?.(() => seen.push("descartado"));
            return Promise.reject(new Error("falla"));
        }),
    );
    assert.deepEqual(seen, ["cuerpo", "hook"]);
});

void test("R6: la UoW con caché ejecuta el hook de inmediato si la interior no sabe de afterCommit", () => {
    const inner = { run: <T>(operation: () => Promise<T>) => operation() };
    const unitOfWork = new CacheAwareUnitOfWork(inner, new TxScope(), {
        bumpAll: () => Promise.resolve(),
    } as unknown as CacheInvalidator);
    const seen: string[] = [];
    unitOfWork.afterCommit(() => seen.push("hook"));
    assert.deepEqual(seen, ["hook"]);
});
