import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ComputePool } from "../src/application/compute-pool.js";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { ComputeUnavailableError, ForbiddenError, UnprocessableEntityError } from "../src/domain/errors.js";
import { GetDistributionReport } from "../src/application/use-cases/reports/get-distribution-report.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { counting } from "./support/counting-repositories.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { addAccount, addExpense, addMovement, addShare, REPORT_RANGE } from "./support/report-facts.js";
import { reportsWorld } from "./support/reports-world.js";
import { categoryResolver } from "./support/category-resolver.js";

const period = REPORT_RANGE;
const run = (w: Awaited<ReturnType<typeof reportsWorld>>, context = w.people.member) =>
    w.distribution.execute({ context, groupId: DEMO_GROUP_ID, period });

async function secondCategory(w: Awaited<ReturnType<typeof reportsWorld>>): Promise<string> {
    const id = randomUUID();
    const now = new Date("2026-01-01T00:00:00Z");
    await w.repos.expenseCategoryRepository.save(
        ExpenseCategory.restore({ id, name: "Transporte", createdAt: now, updatedAt: now }),
    );
    return id;
}

void test("R2: el hogar reparte por categoria con nombre y porcentaje, y por persona pagado y debido", async () => {
    const w = await reportsWorld();
    const transport = await secondCategory(w);
    const rent = await addExpense(w.repos, { amountInCents: 3000, paidBy: DEMO_USER_ID });
    await addShare(w.repos, rent.id, DEMO_USER_ID, 1000);
    await addShare(w.repos, rent.id, OTHER_USER_ID, 1500);
    await addExpense(w.repos, { amountInCents: 1000, paidBy: OTHER_USER_ID, categoryId: transport });
    const { household } = await run(w);
    assert.equal(household.expenseCount, 2);
    assert.equal(household.totalInCents, 4000);
    assert.deepEqual(household.byCategory, [
        {
            categoryId: FIXTURE_CATEGORY_ID,
            categoryName: "Categoria de prueba",
            count: 1,
            totalInCents: 3000,
            percent: 75,
        },
        { categoryId: transport, categoryName: "Transporte", count: 1, totalInCents: 1000, percent: 25 },
    ]);
    // ana absorbe los 500 no asignados de la renta; beto absorbe todo el gasto sin participaciones
    assert.deepEqual(household.byPerson, [
        { userId: DEMO_USER_ID, paidInCents: 3000, owedInCents: 1500 },
        { userId: OTHER_USER_ID, paidInCents: 1000, owedInCents: 2500 },
    ]);
});

void test("R2: personal agrupa EXPENSE de cuentas del solicitante por cuenta y categoria; ingresos y transferencias fuera", async () => {
    const w = await reportsWorld();
    const debit = await addAccount(w.repos, { userId: OTHER_USER_ID, name: "Debito", balanceInCents: 50_000 });
    const card = await addAccount(w.repos, { userId: OTHER_USER_ID, name: "Tarjeta", type: AccountType.CREDIT });
    await addMovement(w.repos, debit.id, { amountInCents: 3000, category: MovementCategory.GROCERIES });
    await addMovement(w.repos, debit.id, { amountInCents: 1000 });
    await addMovement(w.repos, card.id, { amountInCents: 1000, category: MovementCategory.GROCERIES });
    await addMovement(w.repos, debit.id, { type: MovementType.INCOME, amountInCents: 9999 });
    await addMovement(w.repos, debit.id, { type: MovementType.TRANSFER, amountInCents: 777, to: card.id });
    await addMovement(w.repos, debit.id, { amountInCents: 555, date: new Date("2027-01-01T00:00:00Z") });
    const { personal } = await run(w);
    assert.equal(personal.totalInCents, 5000);
    assert.deepEqual(
        personal.byAccount.map((row) => [row.name, row.totalInCents, row.percent]),
        [
            ["Debito", 4000, 80],
            ["Tarjeta", 1000, 20],
        ],
    );
    assert.deepEqual(personal.byCategory, [
        { category: "GROCERIES", categoryName: "Supermercado", totalInCents: 4000, percent: 80 },
        { category: "OTHER", categoryName: "Otro", totalInCents: 1000, percent: 20 },
    ]);
});

void test("R6: personal nunca incluye movimientos de cuentas ajenas, ni para el lector", async () => {
    const w = await reportsWorld();
    const secret = await addAccount(w.repos, { userId: OTHER_USER_ID, name: "Secreta", balanceInCents: 5000 });
    await addMovement(w.repos, secret.id, { amountInCents: 4242 });
    for (const context of [w.people.groupAdmin, w.people.reader]) {
        const { personal } = await run(w, context);
        assert.deepEqual(personal, { totalInCents: 0, byAccount: [], byCategory: [] });
    }
});

void test("R2: un hogar sin gastos responde 200 con ceros y listas vacias", async () => {
    const w = await reportsWorld();
    const report = await run(w, w.people.reader);
    assert.deepEqual(report.household, { expenseCount: 0, totalInCents: 0, byCategory: [], byPerson: [] });
});

void test("R6: no miembro Forbidden (exista o no el hogar), tambien el admin del sistema", async () => {
    const w = await reportsWorld();
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => w.distribution.execute({ context: w.people.outsider, groupId, period }),
            ForbiddenError,
        );
    }
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => w.distribution.execute({ context: w.people.globalAdmin, groupId, period }),
            ForbiddenError,
        );
    }
});

void test("R5/R12: un ComputeError se propaga sin envolver", async () => {
    const error = new ComputeUnavailableError("crashed");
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

void test("R8: exceso de gastos o de participaciones sobre el tope responde UnprocessableEntity", async () => {
    const w = await reportsWorld({ maxFacts: 1 });
    const first = await addExpense(w.repos, { amountInCents: 1 });
    await addShare(w.repos, first.id, DEMO_USER_ID, 1);
    assert.ok(await run(w));
    await addShare(w.repos, first.id, OTHER_USER_ID, 0);
    await assert.rejects(() => run(w), UnprocessableEntityError);
    const fresh = await reportsWorld({ maxFacts: 1 });
    await addExpense(fresh.repos, { amountInCents: 1 });
    await addExpense(fresh.repos, { amountInCents: 2 });
    await assert.rejects(() => run(fresh), UnprocessableEntityError);
});

function countedDistribution(w: Awaited<ReturnType<typeof reportsWorld>>, maxFacts?: number) {
    const accounts = counting(w.repos.accountRepository);
    const reportData = counting(w.repos.reportDataRepository);
    const useCase = new GetDistributionReport({
        groups: w.repos.groupRepository,
        memberships: w.repos.groupMembershipRepository,
        reportData: reportData.repo,
        accounts: accounts.repo,
        categories: categoryResolver(w.repos),
        computePool: new InlineComputePool(),
        maxFacts,
    });
    return { useCase, accounts, reportData };
}

void test("R4: executeHousehold devuelve solo el hogar sin leer cuentas ni movimientos", async () => {
    const w = await reportsWorld();
    const expense = await addExpense(w.repos, { amountInCents: 1000 });
    await addShare(w.repos, expense.id, OTHER_USER_ID, 400);
    const account = await addAccount(w.repos, { name: "Privada" });
    await addMovement(w.repos, account.id, { amountInCents: 1357 });
    const counted = countedDistribution(w);
    const household = await counted.useCase.executeHousehold({
        context: w.people.groupAdmin,
        groupId: DEMO_GROUP_ID,
        period,
    });
    assert.deepEqual(Object.keys(household), ["groupId", "period", "household"]);
    assert.equal(household.household.totalInCents, 1000);
    assert.equal(household.household.byCategory[0].categoryName, "Categoria de prueba");
    assert.deepEqual(counted.accounts.calls, {});
    assert.deepEqual(Object.keys(counted.reportData.calls).sort(), ["expenseFacts", "shareFacts"]);
    assert.doesNotMatch(JSON.stringify(household), /Privada|1357/);
});

void test("R16: execute conserva su salida y su bloque del hogar es el de executeHousehold", async () => {
    const w = await reportsWorld();
    const expense = await addExpense(w.repos, { amountInCents: 1000 });
    await addShare(w.repos, expense.id, OTHER_USER_ID, 400);
    const account = await addAccount(w.repos, { name: "Mia" });
    await addMovement(w.repos, account.id, { amountInCents: 300 });
    const counted = countedDistribution(w);
    const input = { context: w.people.groupAdmin, groupId: DEMO_GROUP_ID, period };
    const full = await counted.useCase.execute(input);
    const { personal, ...rest } = full;
    assert.deepEqual(Object.keys(full), ["groupId", "period", "household", "personal"]);
    assert.deepEqual(await counted.useCase.executeHousehold(input), rest);
    assert.equal(personal.totalInCents, 300);
    assert.equal(counted.accounts.calls.findByUser, 1);
    assert.equal(counted.reportData.calls.movementFacts, 1);
});

void test("R4: un exceso de movimientos personales no hace fallar a executeHousehold; 403/404 iguales", async () => {
    const w = await reportsWorld({ maxFacts: 1 });
    const account = await addAccount(w.repos, { userId: OTHER_USER_ID });
    await addMovement(w.repos, account.id, { amountInCents: 1 });
    await addMovement(w.repos, account.id, { amountInCents: 2 });
    const counted = countedDistribution(w, 1);
    await assert.rejects(
        () => counted.useCase.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period }),
        UnprocessableEntityError,
    );
    assert.ok(await counted.useCase.executeHousehold({ context: w.people.member, groupId: DEMO_GROUP_ID, period }));
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => counted.useCase.executeHousehold({ context: w.people.outsider, groupId, period }),
            ForbiddenError,
        );
    }
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => counted.useCase.executeHousehold({ context: w.people.globalAdmin, groupId, period }),
            ForbiddenError,
        );
    }
});
