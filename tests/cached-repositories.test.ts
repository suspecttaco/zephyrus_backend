import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import type { Expense } from "../src/domain/entities/expense.js";
import type { IExpenseRepository } from "../src/domain/repositories/expense-repository.js";
import { buildHarness, newExpense, newSettlement, PAGE } from "./support/cache-harness.js";

const GROUP_A = randomUUID();
const GROUP_B = randomUUID();

void test("R1: la segunda búsqueda idéntica no llega al repositorio interno", async () => {
    const h = buildHarness();
    await h.repos.expenseRepository.save(newExpense(GROUP_A));
    const first = await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP_A });
    const second = await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 1);
    assert.deepEqual(
        second.items.map((item) => item.toProps()),
        first.items.map((item) => item.toProps()),
    );
    assert.equal(second.total, 1);
    assert.deepEqual(h.layer.stats(), {
        hits: 1,
        misses: 1,
        bypass: 0,
        errors: 0,
        evictions: 0,
        redis: { hits: 0, misses: 0 },
        memory: { hits: 1, misses: 1 },
    });
});

void test("R1: liquidaciones y catálogo también se sirven desde la caché", async () => {
    const h = buildHarness();
    await h.repos.settlementRepository.save(newSettlement(GROUP_A));
    const { settlementRepository, expenseCategoryRepository } = h.layer.repositories;
    await settlementRepository.search({ ...PAGE, groupId: GROUP_A });
    await settlementRepository.search({ ...PAGE, groupId: GROUP_A });
    await expenseCategoryRepository.list(PAGE);
    const again = await expenseCategoryRepository.list(PAGE);
    assert.equal(h.settlements.calls.search, 1);
    assert.equal(h.categories.calls.list, 1);
    assert.ok(again.items.length > 0);
});

void test("R1: findById, listByGroup, búsqueda sin hogar y con eliminados llegan siempre al repositorio", async () => {
    const h = buildHarness();
    const expense = newExpense(GROUP_A);
    await h.repos.expenseRepository.save(expense);
    const repo = h.layer.repositories.expenseRepository;
    for (let i = 0; i < 2; i += 1) {
        await repo.findById(expense.id);
        await repo.listByGroup(GROUP_A);
        await repo.search({ ...PAGE });
        await repo.search({ ...PAGE, groupId: GROUP_A, includeDeleted: true });
    }
    assert.equal(h.expenses.calls.findById, 2);
    assert.equal(h.expenses.calls.listByGroup, 2);
    assert.equal(h.expenses.calls.search, 4);
    assert.equal(h.layer.stats().bypass, 4);
    assert.equal(h.layer.stats().hits, 0);
});

void test("R1: solo tres repositorios leen con caché; los otros seis solo invalidan los reportes al escribir", () => {
    const h = buildHarness();
    assert.deepEqual(Object.keys(h.layer.repositories).sort(), [
        "budgetRepository",
        "crossBalanceRepository",
        "expenseCategoryRepository",
        "expenseParticipationRepository",
        "expenseRepository",
        "groupMembershipRepository",
        "householdDebtRepository",
        "loanRepository",
        "settlementRepository",
    ]);
});

void test("R2/R3: el hogar A nunca aparece en una respuesta del hogar B con la misma consulta", async () => {
    const h = buildHarness();
    const a = newExpense(GROUP_A, "de A");
    const b = newExpense(GROUP_B, "de B");
    await h.repos.expenseRepository.save(a);
    await h.repos.expenseRepository.save(b);
    const repo = h.layer.repositories.expenseRepository;
    const query = { page: 1, limit: 10, sortBy: "createdAt", order: "asc" } as const;
    for (let i = 0; i < 2; i += 1) {
        assert.deepEqual(
            (await repo.search({ ...query, groupId: GROUP_A })).items.map((item) => item.id),
            [a.id],
        );
        assert.deepEqual(
            (await repo.search({ ...query, groupId: GROUP_B })).items.map((item) => item.id),
            [b.id],
        );
    }
    assert.equal(h.expenses.calls.search, 2);
});

void test("R3: una consulta con otra página, límite u orden no comparte entrada", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ page: 1, limit: 10, groupId: GROUP_A });
    await repo.search({ page: 2, limit: 10, groupId: GROUP_A });
    await repo.search({ page: 1, limit: 20, groupId: GROUP_A });
    await repo.search({ page: 1, limit: 10, groupId: GROUP_A, order: "desc" });
    assert.equal(h.expenses.calls.search, 4);
});

void test("R4: un error del repositorio se propaga igual y no deja entrada", async () => {
    const h = buildHarness({ redis: true });
    const failure = new Error("boom del repositorio");
    let armed = true;
    h.expenses.intercept(() => {
        if (armed) {
            armed = false;
            throw failure;
        }
    });
    const repo = h.layer.repositories.expenseRepository;
    await assert.rejects(() => repo.search({ ...PAGE, groupId: GROUP_A }), failure);
    assert.equal(h.redis?.keys().filter((key) => key.startsWith("cache:v1:")).length, 0);
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 2);
});

void test("R4: un valor corrupto en el almacén produce una respuesta correcta desde el repositorio", async () => {
    const h = buildHarness({ redis: true });
    await h.repos.expenseRepository.save(newExpense(GROUP_A));
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP_A });
    const dataKey = h.redis?.keys().find((key) => key.startsWith("cache:v1:expense"));
    assert.ok(dataKey);
    h.redis?.entries.set(dataKey, { value: "{no es json", expiresAt: h.redis.now + 60_000 });
    const page = await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(page.total, 1);
    assert.equal(h.expenses.calls.search, 2);
    assert.equal(h.layer.stats().errors, 1);
    assert.equal(h.redis?.entries.get(dataKey)?.value.startsWith("{"), true);
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 2);
});

void test("R4: una página por encima de CACHE_MAX_ENTRY_BYTES no se almacena", async () => {
    const h = buildHarness({ redis: true, config: { maxEntryBytes: 1024 } });
    for (let i = 0; i < 20; i += 1) await h.repos.expenseRepository.save(newExpense(GROUP_A, "x".repeat(100)));
    const repo = h.layer.repositories.expenseRepository;
    const page = await repo.search({ ...PAGE, groupId: GROUP_A });
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(page.items.length, 20);
    assert.equal(h.expenses.calls.search, 2);
    assert.equal(h.redis?.keys().filter((key) => key.startsWith("cache:v1:")).length, 0);
});

void test("R5: 20 lecturas concurrentes del mismo miss producen una llamada y copias distintas", async () => {
    const h = buildHarness();
    await h.repos.expenseRepository.save(newExpense(GROUP_A));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    h.expenses.intercept(async () => {
        await gate;
    });
    const repo = h.layer.repositories.expenseRepository;
    const reads = Array.from({ length: 20 }, () => repo.search({ ...PAGE, groupId: GROUP_A }));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const pages = await Promise.all(reads);
    assert.equal(h.expenses.calls.search, 1);
    assert.notEqual(pages[0].items[0], pages[1].items[0]);
    assert.equal(new Set(pages.map((page) => page.items[0])).size, 20);
});

void test("R5: dos peticiones no comparten la misma instancia mutable de categoría", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseCategoryRepository;
    const first = await repo.list(PAGE);
    const second = await repo.list(PAGE);
    first.items[0].rename("Mutada");
    assert.notEqual(second.items[0].name, "Mutada");
    assert.notEqual((await repo.list(PAGE)).items[0].name, "Mutada");
});

void test("R5: la entrada expira a los TTL configurados (listados 60 s, catálogo 300 s)", async () => {
    const h = buildHarness({ redis: true });
    const expenses = h.layer.repositories.expenseRepository;
    const categories = h.layer.repositories.expenseCategoryRepository;
    await expenses.search({ ...PAGE, groupId: GROUP_A });
    await categories.list(PAGE);
    const redis = h.redis;
    assert.ok(redis);
    const ttls = redis.keys().map((key) => [key, redis.pttl(key)] as const);
    assert.equal(ttls.find(([key]) => key.includes(":expense:"))?.[1], 60_000);
    assert.equal(ttls.find(([key]) => key.includes(":category:"))?.[1], 300_000);

    h.redis?.advance(59_999);
    await expenses.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 1);
    h.redis?.advance(2);
    await expenses.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 2);
    await categories.list(PAGE);
    assert.equal(h.categories.calls.list, 1);
    h.redis?.advance(300_000);
    await categories.list(PAGE);
    assert.equal(h.categories.calls.list, 2);
});

void test("R5: en memoria la entrada vive el TTL de memoria (30 s) aunque el de listados sea mayor", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP_A });
    h.clock.now += 29_000;
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 1);
    h.clock.now += 2_000;
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 2);
});

void test("R5: toda clave escrita en Redis lleva TTL", async () => {
    const h = buildHarness({ redis: true });
    await h.layer.repositories.expenseRepository.save(newExpense(GROUP_A));
    await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP_A });
    await h.layer.repositories.expenseCategoryRepository.list(PAGE);
    assert.ok((h.redis?.keys().length ?? 0) >= 4);
    for (const set of h.redis?.sets ?? []) assert.ok(set.px !== undefined && set.px > 0);
    for (const key of h.redis?.keys() ?? []) assert.ok((h.redis?.pttl(key) ?? 0) > 0, key);
});

void test("R6: crear, actualizar y borrar un gasto invalidan solo el listado de su hogar", async () => {
    for (const redis of [false, true]) {
        const h = buildHarness({ redis });
        const repo = h.layer.repositories.expenseRepository;
        const original = newExpense(GROUP_A, "uno");
        await repo.save(original);
        await repo.save(newExpense(GROUP_B, "otro"));
        const list = (group: string) => repo.search({ ...PAGE, groupId: group, sortBy: "createdAt", order: "asc" });
        assert.equal((await list(GROUP_A)).total, 1);
        assert.equal((await list(GROUP_B)).total, 1);
        const calls = () => h.expenses.calls.search;
        assert.equal(calls(), 2);

        const created = newExpense(GROUP_A, "dos");
        await repo.save(created);
        assert.equal((await list(GROUP_A)).total, 2);
        assert.equal((await list(GROUP_B)).total, 1);
        assert.equal(calls(), 3, "B sigue en caché");

        await repo.save(created.with({ description: "dos editado" }));
        assert.ok((await list(GROUP_A)).items.some((item) => item.description === "dos editado"));
        assert.equal(calls(), 4);

        assert.equal(await repo.softDelete(created.id, new Date(Date.now() + 1000)), true);
        assert.equal((await list(GROUP_A)).total, 1);
        assert.equal(calls(), 5);
        assert.equal((await list(GROUP_B)).total, 1);
        assert.equal(calls(), 5);
    }
});

void test("R6: las liquidaciones se invalidan por hogar y el catálogo globalmente", async () => {
    const h = buildHarness({ redis: true });
    const settlements = h.layer.repositories.settlementRepository;
    const categories = h.layer.repositories.expenseCategoryRepository;
    const settlement = newSettlement(GROUP_A);
    await settlements.save(settlement);
    await settlements.save(newSettlement(GROUP_B));
    assert.equal((await settlements.search({ ...PAGE, groupId: GROUP_A })).total, 1);
    assert.equal((await settlements.search({ ...PAGE, groupId: GROUP_B })).total, 1);
    await settlements.save(newSettlement(GROUP_A));
    assert.equal((await settlements.search({ ...PAGE, groupId: GROUP_A })).total, 2);
    await settlements.search({ ...PAGE, groupId: GROUP_B });
    assert.equal(h.settlements.calls.search, 3);
    assert.equal(await settlements.softDelete(settlement.id, new Date(Date.now() + 1000)), true);
    assert.equal((await settlements.search({ ...PAGE, groupId: GROUP_A })).total, 1);
    assert.equal(h.settlements.calls.search, 4);

    const before = (await categories.list(PAGE)).total;
    const created = ExpenseCategory.create({ id: randomUUID(), name: "Nueva" });
    await categories.save(created);
    assert.equal((await categories.list(PAGE)).total, before + 1);
    await categories.save((created.rename("Renombrada"), created));
    assert.ok((await categories.list(PAGE)).items.some((item) => item.name === "Renombrada"));
    await categories.delete(created.id);
    assert.equal((await categories.list(PAGE)).total, before);
    assert.equal(h.categories.calls.list, 4);
});

void test("R6: softDelete de un id inexistente devuelve false y no invalida", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(await repo.softDelete(randomUUID(), new Date()), false);
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 1);
});

void test("R6: un save que falla no invalida", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP_A });
    h.expenses.intercept((method) => {
        if (method === "save") throw new Error("save roto");
    });
    await assert.rejects(() => repo.save(newExpense(GROUP_A)), /save roto/);
    h.expenses.intercept(undefined);
    await repo.search({ ...PAGE, groupId: GROUP_A });
    assert.equal(h.expenses.calls.search, 1);
});

void test("R6: una lectura en vuelo cuando llega una escritura no deja la entrada vieja visible", async () => {
    const h = buildHarness({ redis: true });
    await h.repos.expenseRepository.save(newExpense(GROUP_A, "viejo"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const slow: IExpenseRepository = {
        findById: (id, options) => h.repos.expenseRepository.findById(id, options),
        listByGroup: (group, range) => h.repos.expenseRepository.listByGroup(group, range),
        listInvolving: (group, user) => h.repos.expenseRepository.listInvolving(group, user),
        nextFolio: (group) => h.repos.expenseRepository.nextFolio(group),
        sumAmounts: (filter) => h.repos.expenseRepository.sumAmounts(filter),
        save: (expense) => h.repos.expenseRepository.save(expense),
        softDelete: (id, at) => h.repos.expenseRepository.softDelete(id, at),
        async search(query) {
            const snapshot = await h.repos.expenseRepository.search(query);
            await gate;
            return snapshot;
        },
    };
    const { createCacheLayer } = await import("../src/infrastructure/cache/index.js");
    const { loadCacheConfig } = await import("../src/infrastructure/cache/cache-config.js");
    const layer = createCacheLayer({
        persistence: {
            expenseRepository: slow,
            settlementRepository: h.repos.settlementRepository,
            expenseCategoryRepository: h.repos.expenseCategoryRepository,
            expenseParticipationRepository: h.repos.expenseParticipationRepository,
            budgetRepository: h.repos.budgetRepository,
            crossBalanceRepository: h.repos.crossBalanceRepository,
            groupMembershipRepository: h.repos.groupMembershipRepository,
            loanRepository: h.repos.loanRepository,
            householdDebtRepository: h.repos.householdDebtRepository,
            unitOfWork: h.repos.unitOfWork,
        },
        config: loadCacheConfig({}),
        redis: h.redis,
    });
    const repo = layer.repositories.expenseRepository;
    const inFlight = repo.search({ ...PAGE, groupId: GROUP_A });
    await new Promise((resolve) => setImmediate(resolve));
    await repo.save(newExpense(GROUP_A, "nuevo"));
    release();
    assert.equal((await inFlight).total, 1);
    const fresh: Expense[] = (await repo.search({ ...PAGE, groupId: GROUP_A })).items;
    assert.equal(fresh.length, 2);
    assert.deepEqual(fresh.map((item) => item.description).sort(), ["nuevo", "viejo"]);
});

void test("R8: con Redis que lanza los listados responden con datos de la base y la memoria hace hit", async () => {
    const h = buildHarness({ redis: true });
    await h.repos.expenseRepository.save(newExpense(GROUP_A));
    if (h.redis) h.redis.failure = new Error("redis eval timed out");
    const repo = h.layer.repositories.expenseRepository;
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP_A })).total, 1);
    assert.equal((await repo.search({ ...PAGE, groupId: GROUP_A })).total, 1);
    assert.equal(h.expenses.calls.search, 1);
    assert.equal(h.warnings.length, 1);
    assert.equal(h.layer.health(), "degraded");
});

void test("R8: sumAmounts se cachea por filtro y se invalida con save y softDelete como la lista", async () => {
    const h = buildHarness();
    const repo = h.layer.repositories.expenseRepository;
    const expense = newExpense(GROUP_A);
    await repo.save(expense);
    const unit = expense.amount.amountInCents;
    assert.equal(await repo.sumAmounts({ groupId: GROUP_A }), unit);
    assert.equal(await repo.sumAmounts({ groupId: GROUP_A }), unit);
    assert.equal(h.expenses.calls.sumAmounts, 1);
    assert.equal(await repo.sumAmounts({ groupId: GROUP_A, paidBy: randomUUID() }), 0);
    assert.equal(h.expenses.calls.sumAmounts, 2);

    await repo.save(newExpense(GROUP_A));
    assert.equal(await repo.sumAmounts({ groupId: GROUP_A }), unit * 2);
    assert.equal(await repo.softDelete(expense.id, new Date()), true);
    assert.equal(await repo.sumAmounts({ groupId: GROUP_A }), unit);
    assert.equal(h.expenses.calls.sumAmounts, 4);
});
