import { test } from "node:test";
import assert from "node:assert/strict";
import { GetAccountSummary } from "../src/application/use-cases/get-account-summary.js";
import { GetBalanceReport } from "../src/application/use-cases/reports/get-balance-report.js";
import { GetMonthlyReport } from "../src/application/use-cases/reports/get-monthly-report.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { AccountType, MovementCategory, MovementType, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError, UnprocessableEntityError } from "../src/domain/errors.js";
import type { IReportDataRepository } from "../src/domain/repositories/report-data-repository.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { counting } from "./support/counting-repositories.js";
import { installmentWorld } from "./support/installment-world.js";
import { addAccount, addExpense, addMovement, addShare } from "./support/report-facts.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const OWNER: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
const OTHER: AuthenticatedContext = { ownerUserId: OTHER_USER_ID, role: UserRole.MEMBER };
const GLOBAL_ADMIN: AuthenticatedContext = {
    ownerUserId: "77777777-7777-4777-8777-777777777777",
    role: UserRole.HOUSEHOLD_ADMIN,
};
const GLOBAL_READER: AuthenticatedContext = {
    ownerUserId: "88888888-8888-4888-8888-888888888888",
    role: UserRole.READER,
};

async function monthlyWorld(options: { maxFacts?: number; now?: () => Date } = {}) {
    const world = await installmentWorld();
    const { repos } = world;
    const purchases = counting(repos.installmentPurchaseRepository);
    const reportData = counting(repos.reportDataRepository);
    const report = new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: reportData.repo,
        installmentPurchases: purchases.repo,
        maxFacts: options.maxFacts,
        now: options.now ?? (() => NOW),
    });
    return { world, repos, report, purchases, reportData };
}

void test("R2: sin mes usa el mes en curso en America/Mexico_City con el reloj inyectado y devuelve month, from, to y timeZone", async () => {
    const { report } = await monthlyWorld();
    const result = await report.execute({ context: OWNER });
    assert.equal(result.month, "2026-11");
    assert.equal(result.from.toISOString(), "2026-11-01T06:00:00.000Z");
    assert.equal(result.to.toISOString(), "2026-12-01T06:00:00.000Z");
    assert.equal(result.timeZone, "America/Mexico_City");

    const lateOnTheFirst = await monthlyWorld({ now: () => new Date("2026-12-01T05:59:59.999Z") });
    assert.equal((await lateOnTheFirst.report.execute({ context: OWNER })).month, "2026-11");
    const justAfter = await monthlyWorld({ now: () => new Date("2026-12-01T06:00:00.000Z") });
    assert.equal((await justAfter.report.execute({ context: OWNER })).month, "2026-12");
});

void test("R2: los bordes del mes son [from, to): 23:59:59,500 local pertenece al mes y las 00:00:00 del siguiente no", async () => {
    const { repos, report } = await monthlyWorld();
    const account = await addAccount(repos, { name: "Nomina" });
    const dates: [string, number][] = [
        ["2026-10-31T23:59:59.999Z", 1],
        ["2026-11-01T05:59:59.999Z", 2],
        ["2026-11-01T06:00:00.000Z", 4],
        ["2026-12-01T05:59:59.500Z", 8],
        ["2026-12-01T06:00:00.000Z", 16],
    ];
    for (const [date, amountInCents] of dates) {
        await addMovement(repos, account.id, { amountInCents, date: new Date(date) });
    }
    assert.equal((await report.execute({ context: OWNER, month: { year: 2026, month: 11 } })).totalExpensesInCents, 12);
    assert.equal((await report.execute({ context: OWNER, month: { year: 2026, month: 10 } })).totalExpensesInCents, 3);
    assert.equal((await report.execute({ context: OWNER, month: { year: 2026, month: 12 } })).totalExpensesInCents, 16);
});

void test("R2: a las 23:30 locales del 31 de enero (05:30 UTC del 1 de febrero) el movimiento es de enero", async () => {
    const { repos, report } = await monthlyWorld();
    const account = await addAccount(repos);
    await addMovement(repos, account.id, { amountInCents: 5, date: new Date("2027-02-01T05:30:00Z") });
    assert.equal((await report.execute({ context: OWNER, month: { year: 2027, month: 1 } })).totalExpensesInCents, 5);
    assert.equal((await report.execute({ context: OWNER, month: { year: 2027, month: 2 } })).totalExpensesInCents, 0);
});

void test("R2: febrero bisiesto incluye el 29 y diciembre cruza el año", async () => {
    const { repos, report } = await monthlyWorld();
    const account = await addAccount(repos);
    await addMovement(repos, account.id, { amountInCents: 3, date: new Date("2028-02-29T20:00:00Z") });
    await addMovement(repos, account.id, { amountInCents: 5, date: new Date("2028-03-01T05:59:59.999Z") });
    await addMovement(repos, account.id, { amountInCents: 7, date: new Date("2028-03-01T06:00:00Z") });
    const february = await report.execute({ context: OWNER, month: { year: 2028, month: 2 } });
    assert.equal(february.totalExpensesInCents, 8);
    assert.equal(february.to.toISOString(), "2028-03-01T06:00:00.000Z");

    await addMovement(repos, account.id, { amountInCents: 11, date: new Date("2027-01-01T05:59:59.999Z") });
    const december = await report.execute({ context: OWNER, month: { year: 2026, month: 12 } });
    assert.equal(december.month, "2026-12");
    assert.equal(december.to.toISOString(), "2027-01-01T06:00:00.000Z");
});

void test("R3/R4/R5/R7: totales, categorias, cuentas y abonos coinciden con un oraculo que suma el listado de movimientos", async () => {
    const { repos, report } = await monthlyWorld();
    const debit = await addAccount(repos, { name: "Nomina" });
    const cash = await addAccount(repos, { name: "Efectivo" });
    const card = await addAccount(repos, { name: "Visa", type: AccountType.CREDIT });
    await addAccount(repos, { name: "Ahorro" });
    await addMovement(repos, debit.id, { type: MovementType.INCOME, amountInCents: 50_000 });
    await addMovement(repos, debit.id, { amountInCents: 1_200, category: MovementCategory.GROCERIES });
    await addMovement(repos, debit.id, { amountInCents: 300 });
    await addMovement(repos, cash.id, { amountInCents: 150, category: MovementCategory.GROCERIES });
    await addMovement(repos, card.id, { amountInCents: 4_000, category: MovementCategory.ENTERTAINMENT });
    await addMovement(repos, debit.id, { type: MovementType.TRANSFER, amountInCents: 2_500, to: cash.id });
    await addMovement(repos, debit.id, { type: MovementType.TRANSFER, amountInCents: 1_000, to: card.id });
    await addMovement(repos, cash.id, { type: MovementType.TRANSFER, amountInCents: 400, to: card.id });
    await addMovement(repos, debit.id, { amountInCents: 9_999, date: new Date("2026-10-15T12:00:00Z") });

    const result = await report.execute({ context: OWNER });

    const range = { from: result.from.getTime(), to: result.to.getTime() };
    let income = 0;
    let expenses = 0;
    const byCategory = new Map<string, number>();
    for (const account of [debit, cash, card]) {
        for (const movement of await repos.movementRepository.findByAccount(account.id)) {
            const at = movement.date.getTime();
            if (at < range.from || at >= range.to || movement.accountId !== account.id) continue;
            if (movement.type === MovementType.INCOME) income += movement.amount.amountInCents;
            if (movement.type === MovementType.EXPENSE) {
                expenses += movement.amount.amountInCents;
                const key = movement.category ?? "OTHER";
                byCategory.set(key, (byCategory.get(key) ?? 0) + movement.amount.amountInCents);
            }
        }
    }
    assert.equal(result.totalIncomeInCents, income);
    assert.equal(result.totalExpensesInCents, expenses);
    assert.equal(result.netInCents, income - expenses);
    assert.deepEqual(
        Object.fromEntries(result.byCategory.map((row) => [row.category, row.totalInCents])),
        Object.fromEntries(byCategory),
    );
    assert.deepEqual(
        result.byAccount.map((row) => [row.name, row.incomeInCents, row.expensesInCents]),
        [
            ["Efectivo", 0, 150],
            ["Nomina", 50_000, 1_500],
            ["Visa", 0, 4_000],
        ],
    );
    assert.deepEqual(result.cardPayments, {
        totalInCents: 1_400,
        payments: [{ accountId: card.id, name: "Visa", totalInCents: 1_400, count: 2 }],
    });
});

void test("R3: el cargo de una mensualidad a plazos es un gasto y no un ingreso ni una transferencia", async () => {
    const { world, repos } = await monthlyWorld();
    const card = await world.account(OWNER.ownerUserId);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    const movementsBefore = (await repos.movementRepository.findByAccount(card.id)).length;
    await world.chargeNext(purchase.id);
    const charge = (await repos.movementRepository.findByAccount(card.id))[movementsBefore];
    assert.equal(charge.installmentPurchaseId, purchase.id);
    const now = charge.date;
    const result = await new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        installmentPurchases: repos.installmentPurchaseRepository,
        now: () => now,
    }).execute({ context: OWNER });
    assert.equal(result.totalIncomeInCents, 0);
    assert.equal(result.totalExpensesInCents, 1_000);
    assert.equal(result.cards[0].chargesInCents, 1_000);
    assert.equal(result.cards[0].installmentDebtInCents, 5_000);
});

void test("R10: el adelanto por monto es un gasto del dia y la deuda a plazos descuenta el abono parcial", async () => {
    const { world, repos } = await monthlyWorld();
    const card = await world.account(OWNER.ownerUserId);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 10, monthlyPaymentInCents: 300 });
    const { movement } = await world.advance(OWNER, purchase.id, { amountInCents: 2_600 });
    const now = movement.date;
    const result = await new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        installmentPurchases: repos.installmentPurchaseRepository,
        now: () => now,
    }).execute({ context: OWNER });
    assert.equal(result.totalExpensesInCents, 2_600);
    assert.equal(result.cards[0].chargesInCents, 2_600);
    assert.equal(result.cards[0].installmentDebtInCents, 400);
});

void test("R8: cards trae una fila por tarjeta propia, con y sin actividad, y coincide con el resumen de cada cuenta", async () => {
    const { world, repos, purchases } = await monthlyWorld();
    const active = await world.account(OWNER.ownerUserId);
    const idle = await world.account(OWNER.ownerUserId);
    await world.account(OWNER.ownerUserId, AccountType.DEBIT);
    await world.account(OTHER.ownerUserId);
    const live = await world.seedPurchase(active.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    const settled = await world.seedPurchase(active.id, { totalInstallments: 1, monthlyPaymentInCents: 500 });
    const cancelled = await world.seedPurchase(active.id, { totalInstallments: 3, monthlyPaymentInCents: 700 });
    await world.seedPurchase(idle.id, { totalInstallments: 2, monthlyPaymentInCents: 300 });
    await world.chargeNext(settled.id);
    await world.cancel(OWNER, cancelled.id);
    await world.chargeNext(live.id);
    await world.advance(OWNER, live.id, 1);
    const dated = new Date(
        Math.max(...(await repos.movementRepository.findByAccount(active.id)).map((m) => m.date.getTime())),
    );
    const summary = new GetAccountSummary(
        repos.accountRepository,
        repos.installmentPurchaseRepository,
        repos.personalDebtRepository,
        world.now,
    );

    const reportAtPayment = new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        installmentPurchases: purchases.repo,
        now: () => dated,
    });
    const result = await reportAtPayment.execute({ context: OWNER });

    assert.equal(result.cards.length, 2);
    assert.equal(purchases.calls.findActiveByAccounts, 1);
    assert.equal("findByAccount" in purchases.calls, false);
    for (const row of result.cards) {
        const expected = await summary.execute({ accountId: row.accountId, context: OWNER });
        assert.equal(row.balanceInCents, expected.balanceInCents);
        assert.equal(row.installmentDebtInCents, expected.installmentDebtInCents);
        assert.equal(row.totalDebtInCents, expected.totalDebtInCents);
        assert.equal(row.creditLimitInCents, expected.creditLimitInCents);
    }
    const activeRow = result.cards.find((row) => row.accountId === active.id);
    assert.ok(activeRow);
    assert.equal(activeRow.chargesInCents, 1_000 + 1_000 + 500);
    assert.equal(activeRow.installmentDebtInCents, 4_000);
    const idleRow = result.cards.find((row) => row.accountId === idle.id);
    assert.ok(idleRow);
    assert.equal(idleRow.chargesInCents, 0);
    assert.equal(idleRow.paymentsInCents, 0);
    assert.equal(idleRow.installmentDebtInCents, 600);
    assert.equal(idleRow.totalDebtInCents, 600);
});

void test("R3/R8: la suma de gastos de las tarjetas mas los de las demas cuentas es el total de gastos", async () => {
    const { repos, report } = await monthlyWorld();
    const debit = await addAccount(repos, { name: "Nomina" });
    const card = await addAccount(repos, { name: "Visa", type: AccountType.CREDIT });
    await addMovement(repos, debit.id, { amountInCents: 700 });
    await addMovement(repos, card.id, { amountInCents: 2_300 });
    const result = await report.execute({ context: OWNER });
    const cardCharges = result.cards.reduce((sum, row) => sum + row.chargesInCents, 0);
    const otherExpenses = result.byAccount
        .filter((row) => row.type !== AccountType.CREDIT)
        .reduce((sum, row) => sum + row.expensesInCents, 0);
    assert.equal(cardCharges + otherExpenses, result.totalExpensesInCents);
});

void test("R10: el reporte pide una sola lectura acotada de hechos y nunca recorre movimientos por cuenta", async () => {
    const { repos, report, reportData } = await monthlyWorld({ maxFacts: 10 });
    const account = await addAccount(repos);
    await addMovement(repos, account.id, { amountInCents: 10 });
    const seen: number[] = [];
    reportData.intercept((method, args) => {
        if (method === "monthlyMovementFacts") seen.push(args[2] as number);
    });
    await report.execute({ context: OWNER });
    assert.deepEqual(seen, [11]);
    assert.equal(reportData.calls.monthlyMovementFacts, 1);
    assert.equal("movementFacts" in reportData.calls, false);
});

void test("R10: con mas hechos que el tope responde report_too_large y justo en el tope pasa", async () => {
    const { repos, report } = await monthlyWorld({ maxFacts: 3 });
    const account = await addAccount(repos);
    for (let index = 0; index < 3; index += 1) await addMovement(repos, account.id, { amountInCents: index + 1 });
    assert.equal((await report.execute({ context: OWNER })).totalExpensesInCents, 6);
    await addMovement(repos, account.id, { amountInCents: 4 });
    await assert.rejects(report.execute({ context: OWNER }), (error: unknown) => {
        assert.ok(error instanceof UnprocessableEntityError);
        assert.equal(error.message, "report_too_large");
        return true;
    });
});

void test("R12: administrador global y lector global solo ven sus propias cuentas", async () => {
    const { repos, report } = await monthlyWorld();
    const owner = await addAccount(repos, { name: "Ajena" });
    await addMovement(repos, owner.id, { amountInCents: 1_000 });
    for (const context of [GLOBAL_ADMIN, GLOBAL_READER, OTHER]) {
        const result = await report.execute({ context });
        assert.equal(result.totalExpensesInCents, 0);
        assert.deepEqual(result.byAccount, []);
        assert.deepEqual(result.cards, []);
    }
    assert.equal((await report.execute({ context: OWNER })).totalExpensesInCents, 1_000);
});

void test("R12: un usuario sin cuentas recibe ceros y arreglos vacios", async () => {
    const { report } = await monthlyWorld();
    const result = await report.execute({ context: OTHER });
    assert.equal(result.totalIncomeInCents, 0);
    assert.equal(result.totalExpensesInCents, 0);
    assert.equal(result.netInCents, 0);
    assert.deepEqual(result.byCategory, []);
    assert.deepEqual(result.byAccount, []);
    assert.deepEqual(result.byPerson, []);
    assert.deepEqual(result.cardPayments, { totalInCents: 0, payments: [] });
    assert.deepEqual(result.cards, []);
});

void test("R6: byPerson con grupo coincide con un oraculo escrito sobre los datos y sin grupo es vacio", async () => {
    const { repos, report } = await monthlyWorld();
    const plan: [string, string, number, [string, number][]][] = [
        ["2026-11-05T15:00:00Z", DEMO_USER_ID, 4_000, [[OTHER_USER_ID, 1_000]]],
        ["2026-11-20T15:00:00Z", OTHER_USER_ID, 900, []],
        [
            "2026-11-12T15:00:00Z",
            DEMO_USER_ID,
            3_000,
            [
                [DEMO_USER_ID, 1_000],
                [OTHER_USER_ID, 2_000],
            ],
        ],
        ["2026-10-16T15:00:00Z", DEMO_USER_ID, 250, []],
    ];
    const paid = new Map<string, number>();
    const owed = new Map<string, number>();
    const add = (map: Map<string, number>, key: string, cents: number) => map.set(key, (map.get(key) ?? 0) + cents);
    for (const [date, paidBy, amountInCents, shares] of plan) {
        const expense = await addExpense(repos, { amountInCents, paidBy, date: new Date(date) });
        for (const [userId, cents] of shares) await addShare(repos, expense.id, userId, cents);
        if (!date.startsWith("2026-11")) continue;
        add(paid, paidBy, amountInCents);
        for (const [userId, cents] of shares) add(owed, userId, cents);
        add(owed, paidBy, amountInCents - shares.reduce((sum, [, cents]) => sum + cents, 0));
    }
    const expected = [...new Set([...paid.keys(), ...owed.keys()])]
        .sort()
        .map((userId) => ({ userId, paidInCents: paid.get(userId) ?? 0, owedInCents: owed.get(userId) ?? 0 }));

    const withGroup = await report.execute({ context: OWNER, groupId: DEMO_GROUP_ID });
    assert.deepEqual(withGroup.byPerson, expected);
    assert.equal(
        withGroup.byPerson.reduce((sum, row) => sum + row.paidInCents, 0),
        withGroup.byPerson.reduce((sum, row) => sum + row.owedInCents, 0),
    );
    assert.deepEqual((await report.execute({ context: OWNER })).byPerson, []);
    assert.equal(withGroup.totalExpensesInCents, 0);
});

void test("R6/R12: el acceso al grupo responde igual que el balance para miembro, ajeno, inexistente y mal formado", async () => {
    const { repos, report } = await monthlyWorld();
    const balance = new GetBalanceReport({
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        computePool: new InlineComputePool(),
        crossBalances: repos.crossBalanceRepository,
        accounts: repos.accountRepository,
        installments: repos.installmentPurchaseRepository,
        now: () => NOW,
    });
    const period = { from: new Date("2026-11-01T06:00:00Z"), to: new Date("2026-12-01T06:00:00Z") };
    const outcome = async (run: () => Promise<unknown>) => {
        try {
            await run();
            return "ok";
        } catch (error) {
            return error instanceof Error ? error.constructor.name : "other";
        }
    };
    const outsider: AuthenticatedContext = {
        ownerUserId: "99999999-9999-4999-8999-999999999999",
        role: UserRole.MEMBER,
    };
    const cases: [AuthenticatedContext, string][] = [
        [OWNER, DEMO_GROUP_ID],
        [outsider, DEMO_GROUP_ID],
        [GLOBAL_ADMIN, DEMO_GROUP_ID],
        [GLOBAL_ADMIN, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
        [GLOBAL_ADMIN, "no-es-un-uuid"],
        [outsider, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
    ];
    for (const [context, groupId] of cases) {
        assert.equal(
            await outcome(() => report.execute({ context, groupId })),
            await outcome(() => balance.execute({ context, groupId, period })),
            `${context.role} ${groupId}`,
        );
    }
    await assert.rejects(report.execute({ context: outsider, groupId: DEMO_GROUP_ID }), ForbiddenError);
    await assert.rejects(
        report.execute({ context: GLOBAL_ADMIN, groupId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }),
        NotFoundError,
    );
});

void test("R10: el tope tambien aplica a los hechos de grupo", async () => {
    const { repos, report } = await monthlyWorld({ maxFacts: 1 });
    await addExpense(repos, { amountInCents: 10 });
    await addExpense(repos, { amountInCents: 20 });
    await assert.rejects(report.execute({ context: OWNER, groupId: DEMO_GROUP_ID }), UnprocessableEntityError);
});

void test("R10: la lectura de hechos recibe solo ids de cuentas propias", async () => {
    const { repos, reportData, report } = await monthlyWorld();
    const mine = await addAccount(repos);
    const theirs = await addAccount(repos, { userId: OTHER_USER_ID });
    const requested: string[][] = [];
    reportData.intercept((method, args) => {
        if (method === "monthlyMovementFacts") requested.push([...(args[0] as string[])]);
    });
    await report.execute({ context: OWNER });
    assert.deepEqual(requested, [[mine.id]]);
    assert.ok(!requested[0].includes(theirs.id));
});

const unused: IReportDataRepository = {
    expenseFacts: () => Promise.reject(new Error("no se esperaba")),
    shareFacts: () => Promise.reject(new Error("no se esperaba")),
    movementFacts: () => Promise.reject(new Error("no se esperaba")),
    monthlyMovementFacts: () => Promise.resolve([]),
};

void test("R10: sin grupo el reporte no lee hechos de gastos de grupo ni movimientos de un solo tipo", async () => {
    const { repos } = await monthlyWorld();
    const report = new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: unused,
        installmentPurchases: repos.installmentPurchaseRepository,
        now: () => NOW,
    });
    await addAccount(repos);
    assert.equal((await report.execute({ context: OWNER })).totalExpensesInCents, 0);
});

void test("R15: el cargo automatico cae en el mes de su fecha de cargo y el reembolso en el mes de la cancelacion, sin doble conteo", async () => {
    const { world, report } = await monthlyWorld();
    const card = await world.account(OWNER.ownerUserId);
    world.setNow(new Date("2026-10-05T18:00:00Z"));
    const purchase = await world.create(OWNER, card.id, {
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    // La primera se carga al registrar; un barrido atrasado carga octubre y noviembre en diciembre: cada cargo conserva su fecha de corte.
    assert.deepEqual(await world.charge(purchase.id, 2, new Date("2026-12-02T18:00:00Z")), { charged: 2 });
    world.setNow(new Date("2026-12-10T18:00:00Z"));
    await world.cancel(OWNER, purchase.id);

    const monthOf = async (month: number) => {
        const result = await report.execute({ context: OWNER, month: { year: 2026, month } });
        const row = result.byAccount.find((account) => account.accountId === card.id);
        return [row?.expensesInCents ?? 0, row?.incomeInCents ?? 0];
    };
    assert.deepEqual(await monthOf(10), [2_000, 0]);
    assert.deepEqual(await monthOf(11), [1_000, 0]);
    assert.deepEqual(await monthOf(12), [0, 3_000]);
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.equal(stored?.currentBalance.amountInCents, 0);
});
