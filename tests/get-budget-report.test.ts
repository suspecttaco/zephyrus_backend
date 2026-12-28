import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ComputePool } from "../src/application/compute-pool.js";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { ComputeTimeoutError, ForbiddenError, UnprocessableEntityError } from "../src/domain/errors.js";
import { DEMO_GROUP_ID, FIXTURE_CATEGORY_ID } from "./contracts/fixtures.js";
import { addBudget, addExpense, REPORT_RANGE } from "./support/report-facts.js";
import { reportsWorld } from "./support/reports-world.js";
import type { ReportsWorld } from "./support/reports-world.js";

const period = REPORT_RANGE;
const run = (w: ReportsWorld, context = w.people.member, range = period) =>
    w.budget.execute({ context, groupId: DEMO_GROUP_ID, period: range });

async function category(w: ReportsWorld, name: string): Promise<string> {
    const id = randomUUID();
    const now = new Date("2026-01-01T00:00:00Z");
    await w.repos.expenseCategoryRepository.save(ExpenseCategory.restore({ id, name, createdAt: now, updatedAt: now }));
    return id;
}

void test("R4: una fila por presupuesto con consumo, restante, desvio, porcentaje y exceeded", async () => {
    const w = await reportsWorld();
    const food = await category(w, "Comida");
    await addBudget(w.repos, { limitAmountInCents: 10_000 });
    await addBudget(w.repos, { categoryId: food, limitAmountInCents: 2000 });
    await addExpense(w.repos, { amountInCents: 6000 });
    await addExpense(w.repos, { categoryId: food, amountInCents: 2500 });
    const report = await run(w);
    assert.deepEqual(
        report.rows.map(({ budgetId: _id, ...row }) => row),
        [
            {
                categoryId: food,
                categoryName: "Comida",
                periodStart: period.from,
                periodEnd: period.to,
                limitInCents: 2000,
                consumedInCents: 2500,
                remainingInCents: -500,
                deviationInCents: 500,
                usedPercent: 125,
                exceeded: true,
            },
            {
                categoryId: FIXTURE_CATEGORY_ID,
                categoryName: "Categoria de prueba",
                periodStart: period.from,
                periodEnd: period.to,
                limitInCents: 10_000,
                consumedInCents: 6000,
                remainingInCents: 4000,
                deviationInCents: -4000,
                usedPercent: 60,
                exceeded: false,
            },
        ],
    );
    assert.deepEqual(report.totals, {
        limitInCents: 12_000,
        consumedInCents: 8500,
        deviationInCents: -3500,
        usedPercent: 70.83,
    });
    assert.deepEqual(report.unbudgeted, []);
});

void test("R4: el consumo usa el periodo propio del presupuesto aunque el filtro sea mas corto", async () => {
    const w = await reportsWorld();
    await addBudget(w.repos, {
        limitAmountInCents: 10_000,
        periodStart: new Date("2026-10-01T06:00:00Z"),
        periodEnd: new Date("2027-01-01T06:00:00Z"),
    });
    await addExpense(w.repos, { amountInCents: 4000, date: new Date("2026-10-15T12:00:00Z") });
    await addExpense(w.repos, { amountInCents: 3000, date: new Date("2026-11-15T12:00:00Z") });
    await addExpense(w.repos, { amountInCents: 900, date: new Date("2027-01-02T12:00:00Z") });
    const report = await run(w);
    assert.equal(report.rows[0].consumedInCents, 7000);
    assert.equal(report.rows[0].usedPercent, 70);
    assert.deepEqual(report.period, period);
});

void test("R4: gasto exactamente igual al limite no esta excedido", async () => {
    const w = await reportsWorld();
    await addBudget(w.repos, { limitAmountInCents: 5000 });
    await addExpense(w.repos, { amountInCents: 5000 });
    const [row] = (await run(w)).rows;
    assert.equal(row.exceeded, false);
    assert.equal(row.deviationInCents, 0);
    assert.equal(row.usedPercent, 100);
});

void test("R4: categorias con gasto y sin presupuesto solapado van a unbudgeted con su nombre", async () => {
    const w = await reportsWorld();
    const travel = await category(w, "Viajes");
    await addBudget(w.repos, { limitAmountInCents: 1000 });
    await addExpense(w.repos, { categoryId: travel, amountInCents: 700 });
    await addExpense(w.repos, { categoryId: travel, amountInCents: 300 });
    await addExpense(w.repos, { categoryId: travel, amountInCents: 5, date: new Date("2027-02-01T00:00:00Z") });
    const report = await run(w);
    assert.deepEqual(report.unbudgeted, [{ categoryId: travel, categoryName: "Viajes", spentInCents: 1000 }]);
});

void test("R4: un hogar sin presupuestos responde 200 con filas vacias, totales 0 y todo el gasto sin presupuesto", async () => {
    const w = await reportsWorld();
    await addExpense(w.repos, { amountInCents: 1200 });
    const report = await run(w, w.people.reader);
    assert.deepEqual(report.rows, []);
    assert.deepEqual(report.totals, { limitInCents: 0, consumedInCents: 0, deviationInCents: 0, usedPercent: null });
    assert.deepEqual(report.unbudgeted, [
        { categoryId: FIXTURE_CATEGORY_ID, categoryName: "Categoria de prueba", spentInCents: 1200 },
    ]);
});

void test("R4: pagina internamente mas de 200 presupuestos", async () => {
    const w = await reportsWorld();
    const ids: string[] = [];
    for (let index = 0; index < 205; index += 1) {
        const id = await category(w, `Cat ${String(index)}`);
        ids.push(id);
        await addBudget(w.repos, { categoryId: id, limitAmountInCents: 100 });
    }
    assert.equal((await run(w)).rows.length, 205);
});

void test("R6: no miembro Forbidden, tambien el admin del sistema, y los demas roles leen", async () => {
    const w = await reportsWorld();
    await assert.rejects(() => run(w, w.people.outsider), ForbiddenError);
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => w.budget.execute({ context: w.people.globalAdmin, groupId, period }),
            ForbiddenError,
        );
    }
    for (const context of [w.people.groupAdmin, w.people.member, w.people.reader]) {
        assert.ok(await run(w, context));
    }
});

void test("R5/R12: el reporte de presupuesto deja pasar un ComputeError del pool sin envolver", async () => {
    const error = new ComputeTimeoutError();
    const pool: ComputePool = {
        driver: "inline",
        run: () => Promise.reject(error),
        stats: () => ({
            driver: "inline",
            totalWorkers: 0,
            busyWorkers: 0,
            idleWorkers: 0,
            pendingTasks: 0,
            activeTasks: 0,
        }),
        close: () => Promise.resolve(),
    };
    const w = await reportsWorld({ computePool: pool });
    await assert.rejects(
        () => run(w),
        (thrown: unknown) => thrown === error,
    );
});

void test("R8: mas gastos que el tope responde UnprocessableEntity", async () => {
    const w = await reportsWorld({ maxFacts: 1 });
    await addExpense(w.repos, { amountInCents: 1 });
    assert.ok(await run(w));
    await addExpense(w.repos, { amountInCents: 2 });
    await assert.rejects(() => run(w), UnprocessableEntityError);
});
