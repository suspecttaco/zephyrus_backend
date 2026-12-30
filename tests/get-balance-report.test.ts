import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ComputePool } from "../src/application/compute-pool.js";
import { GetBalanceReport } from "../src/application/use-cases/reports/get-balance-report.js";
import { AccountType } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import {
    ComputeTimeoutError,
    ComputeUnavailableError,
    ForbiddenError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { counting } from "./support/counting-repositories.js";
import { addAccount, addExpense, addInstallment, REPORT_RANGE } from "./support/report-facts.js";
import { NOW, reportsWorld } from "./support/reports-world.js";

const period = REPORT_RANGE;

function rejectingPool(error: Error): ComputePool {
    return {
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
}

void test("R1: el hogar trae netos de saldos_cruzados ordenados, gasto del periodo y asOf del reloj", async () => {
    const w = await reportsWorld();
    await w.owes(OTHER_USER_ID, DEMO_USER_ID, 700);
    await addExpense(w.repos, { amountInCents: 1000 });
    await addExpense(w.repos, { amountInCents: 250 });
    await addExpense(w.repos, { amountInCents: 999, date: new Date("2026-12-15T00:00:00Z") });
    const report = await w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period });
    assert.equal(report.groupId, DEMO_GROUP_ID);
    assert.equal(report.asOf.getTime(), NOW.getTime());
    assert.deepEqual(report.period, { ...period, expenseCount: 2, expensesInCents: 1250 });
    assert.deepEqual(report.household, {
        members: [
            { userId: DEMO_USER_ID, netInCents: 700 },
            { userId: w.readerId, netInCents: 0 },
            { userId: OTHER_USER_ID, netInCents: -700 },
        ],
        totalOwedInCents: 700,
        openDebtsInCents: 0,
        disputedDebtsInCents: 0,
    });
});

void test("R1: un hogar vacio responde con ceros y la lista de miembros, nunca 404", async () => {
    const w = await reportsWorld();
    const report = await w.balance.execute({ context: w.people.reader, groupId: DEMO_GROUP_ID, period });
    assert.deepEqual(report.period, { ...period, expenseCount: 0, expensesInCents: 0 });
    assert.equal(report.household.members.length, 3);
    assert.ok(report.household.members.every((member) => member.netInCents === 0));
    assert.equal(report.household.totalOwedInCents, 0);
});

void test("R1: personal suma activos, credito usado y disponible, utilizacion, deuda a plazos y patrimonio neto", async () => {
    const w = await reportsWorld();
    await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "Nomina",
        type: AccountType.DEBIT,
        balanceInCents: 80_000,
    });
    await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "Efectivo",
        type: AccountType.CASH,
        balanceInCents: 5000,
    });
    const card = await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        balanceInCents: 25_000,
        creditLimitInCents: 100_000,
    });
    const purchase = await addInstallment(w.repos, card.id, { monthlyPaymentInCents: 1000, totalInstallments: 12 });
    card.reserveCredit(purchase.remainingDebt);
    await w.repos.accountRepository.save(card);
    const { personal } = await w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period });
    assert.deepEqual(
        personal.accounts.map((account) => [
            account.name,
            account.balanceInCents,
            account.usedCreditInCents,
            account.installmentReservedInCents,
            account.availableCreditInCents,
        ]),
        [
            ["Efectivo", 5000, null, 0, null],
            ["Nomina", 80_000, null, 0, null],
            ["Tarjeta", 25_000, 25_000, 12_000, 63_000],
        ],
    );
    assert.equal(personal.assetsInCents, 85_000);
    assert.equal(personal.creditUsedInCents, 25_000);
    assert.equal(personal.creditBalanceInFavorInCents, 0);
    assert.equal(personal.creditLimitInCents, 100_000);
    assert.equal(personal.availableCreditInCents, 63_000);
    assert.equal(personal.creditUtilizationPercent, 37);
    assert.equal(personal.installmentDebtInCents, 12_000);
    assert.equal(personal.netWorthInCents, 60_000);
});

void test("R10: un adelanto parcial baja la deuda a plazos y la reserva en lo adelantado", async () => {
    const w = await reportsWorld();
    const card = await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        balanceInCents: 0,
        creditLimitInCents: 100_000,
    });
    const purchase = await addInstallment(w.repos, card.id, { monthlyPaymentInCents: 1000, totalInstallments: 12 });
    card.reserveCredit(purchase.remainingDebt);
    purchase.prepayAmount(Money.fromCents(2_500));
    card.chargeReservedInstallment(Money.fromCents(2_500));
    await w.repos.accountRepository.save(card);
    await w.repos.installmentPurchaseRepository.save(purchase);
    const { personal } = await w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period });
    assert.deepEqual(
        personal.accounts.map((account) => [account.balanceInCents, account.installmentReservedInCents]),
        [[2_500, 9_500]],
    );
    assert.equal(personal.installmentDebtInCents, 9_500);
});

void test("R1: un solicitante sin cuentas recibe lista vacia y totales 0", async () => {
    const w = await reportsWorld();
    const { personal } = await w.balance.execute({ context: w.people.reader, groupId: DEMO_GROUP_ID, period });
    assert.deepEqual(personal.accounts, []);
    assert.equal(personal.assetsInCents, 0);
    assert.equal(personal.netWorthInCents, 0);
    assert.equal(personal.creditUtilizationPercent, null);
});

void test("R6: personal contiene solo cuentas del solicitante, y el administrador del sistema ajeno no ve nada global y de hogar", async () => {
    const w = await reportsWorld();
    await addAccount(w.repos, { userId: OTHER_USER_ID, name: "Privada de beto", balanceInCents: 9999 });
    await addAccount(w.repos, { userId: DEMO_USER_ID, name: "Privada de ana", balanceInCents: 1357 });
    const asGroupAdmin = await w.balance.execute({ context: w.people.groupAdmin, groupId: DEMO_GROUP_ID, period });
    assert.deepEqual(
        asGroupAdmin.personal.accounts.map((account) => account.name),
        ["Privada de ana"],
    );
    await assert.rejects(
        w.balance.execute({ context: w.people.globalAdmin, groupId: DEMO_GROUP_ID, period }),
        ForbiddenError,
    );
});

void test("R6: un no miembro recibe Forbidden exista o no el hogar y sin tocar datos; el admin del sistema tambien", async () => {
    const w = await reportsWorld();
    const touched: string[] = [];
    const spy = new Proxy(w.repos.reportDataRepository, {
        get(target, property, receiver) {
            touched.push(String(property));
            return Reflect.get(target, property, receiver) as unknown;
        },
    });
    const guarded = new GetBalanceReport({
        groups: w.repos.groupRepository,
        memberships: w.repos.groupMembershipRepository,
        reportData: spy,
        crossBalances: w.repos.crossBalanceRepository,
        accounts: w.repos.accountRepository,
        installments: w.repos.installmentPurchaseRepository,
        computePool: rejectingPool(new Error("must not run")),
    });
    for (const groupId of [DEMO_GROUP_ID, randomUUID(), "no-es-uuid"]) {
        await assert.rejects(() => guarded.execute({ context: w.people.outsider, groupId, period }), ForbiddenError);
    }
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(() => guarded.execute({ context: w.people.globalAdmin, groupId, period }), ForbiddenError);
    }
    assert.deepEqual(touched, []);
});

void test("R5/R12: el reporte de balance deja pasar un ComputeError del pool sin envolver", async () => {
    for (const error of [new ComputeTimeoutError(), new ComputeUnavailableError("saturated")]) {
        const w = await reportsWorld({ computePool: rejectingPool(error) });
        await assert.rejects(
            () => w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period }),
            (thrown: unknown) => thrown === error,
        );
    }
});

void test("R8: mas hechos que el tope responde UnprocessableEntity sin ejecutar la tarea; justo el tope es valido", async () => {
    const w = await reportsWorld({ maxFacts: 2 });
    await addExpense(w.repos, { amountInCents: 1 });
    await addExpense(w.repos, { amountInCents: 2 });
    const report = await w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period });
    assert.equal(report.period.expenseCount, 2);
    await addExpense(w.repos, { amountInCents: 3 });
    await assert.rejects(
        () => w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period }),
        UnprocessableEntityError,
    );
});

function countedBalance(w: Awaited<ReturnType<typeof reportsWorld>>, maxFacts?: number) {
    const accounts = counting(w.repos.accountRepository);
    const installments = counting(w.repos.installmentPurchaseRepository);
    const reportData = counting(w.repos.reportDataRepository);
    const useCase = new GetBalanceReport({
        groups: w.repos.groupRepository,
        memberships: w.repos.groupMembershipRepository,
        reportData: reportData.repo,
        crossBalances: w.repos.crossBalanceRepository,
        accounts: accounts.repo,
        installments: installments.repo,
        computePool: new InlineComputePool(),
        maxFacts,
        now: () => NOW,
    });
    return { useCase, accounts, installments, reportData };
}

void test("R4: executeHousehold devuelve el bloque del hogar sin leer cuentas, compras a plazos ni movimientos", async () => {
    const w = await reportsWorld();
    await w.owes(OTHER_USER_ID, DEMO_USER_ID, 700);
    await addExpense(w.repos, { amountInCents: 1000 });
    await addAccount(w.repos, { name: "Privada", type: AccountType.CREDIT, balanceInCents: 9999 });
    const counted = countedBalance(w);
    const household = await counted.useCase.executeHousehold({
        context: w.people.groupAdmin,
        groupId: DEMO_GROUP_ID,
        period,
    });
    assert.deepEqual(Object.keys(household), ["groupId", "asOf", "period", "household"]);
    assert.deepEqual(household.period, { ...period, expenseCount: 1, expensesInCents: 1000 });
    assert.equal(household.household.totalOwedInCents, 700);
    assert.deepEqual(counted.accounts.calls, {});
    assert.deepEqual(counted.installments.calls, {});
    assert.deepEqual(Object.keys(counted.reportData.calls), ["expenseFacts"]);
    assert.doesNotMatch(JSON.stringify(household), /Privada|9999/);
});

void test("R16: execute conserva su salida y sus lecturas, y su bloque del hogar es el de executeHousehold", async () => {
    const w = await reportsWorld();
    await w.owes(OTHER_USER_ID, DEMO_USER_ID, 700);
    await addExpense(w.repos, { amountInCents: 1000 });
    await addAccount(w.repos, { name: "Mia", balanceInCents: 500 });
    const counted = countedBalance(w);
    const input = { context: w.people.groupAdmin, groupId: DEMO_GROUP_ID, period };
    const full = await counted.useCase.execute(input);
    const { personal, ...rest } = full;
    assert.deepEqual(Object.keys(full), ["groupId", "asOf", "period", "household", "personal"]);
    assert.deepEqual(await counted.useCase.executeHousehold(input), rest);
    assert.equal(personal.assetsInCents, 500);
    assert.equal(counted.accounts.calls.findByUser, 1);
});

void test("R4: un exceso de hechos personales no hace fallar a executeHousehold y 403/404 son iguales a execute", async () => {
    const w = await reportsWorld({ maxFacts: 1 });
    await addExpense(w.repos, { amountInCents: 1 });
    const counted = countedBalance(w, 1);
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
    await addExpense(w.repos, { amountInCents: 2 });
    await assert.rejects(
        () => counted.useCase.executeHousehold({ context: w.people.member, groupId: DEMO_GROUP_ID, period }),
        UnprocessableEntityError,
    );
});

void test("R15, R25: una tarjeta con saldo a favor no suma credito usado, suma al patrimonio y no amplia el limite", async () => {
    const w = await reportsWorld();
    await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "Nomina",
        type: AccountType.DEBIT,
        balanceInCents: 10_000,
    });
    await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        balanceInCents: -4_000,
        creditLimitInCents: 100_000,
    });
    const { personal } = await w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period });
    const card = personal.accounts.find((account) => account.name === "Tarjeta");
    assert.deepEqual(
        [card?.usedCreditInCents, card?.balanceInFavorInCents, card?.availableCreditInCents],
        [0, 4_000, 100_000],
    );
    assert.equal(personal.creditUsedInCents, 0);
    assert.equal(personal.creditBalanceInFavorInCents, 4_000);
    assert.equal(personal.availableCreditInCents, 100_000);
    assert.equal(personal.creditUtilizationPercent, 0);
    assert.equal(personal.netWorthInCents, 14_000);
});

function untouchable(name: string): never {
    return new Proxy({} as never, {
        get: (_target, property) => () => assert.fail(`no debe usarse ${name}.${String(property)}`),
    });
}

void test("R1/R8/R9/R11: el balance personal no consulta hogares, membresias ni cache y solo trae lo propio", async () => {
    const w = await reportsWorld();
    await addAccount(w.repos, { userId: OTHER_USER_ID, name: "Propia", balanceInCents: 700 });
    await addAccount(w.repos, { userId: DEMO_USER_ID, name: "Ajena", balanceInCents: 9999 });
    const balance = new GetBalanceReport({
        groups: untouchable("groups"),
        memberships: untouchable("memberships"),
        reportData: untouchable("reportData"),
        crossBalances: untouchable("crossBalances"),
        householdDebts: untouchable("householdDebts"),
        reportCache: untouchable("reportCache"),
        accounts: w.repos.accountRepository,
        installments: w.repos.installmentPurchaseRepository,
        computePool: new InlineComputePool(),
        now: () => NOW,
    });
    const report = await balance.executePersonal({ context: w.people.member });
    assert.equal(report.asOf.getTime(), NOW.getTime());
    assert.deepEqual(
        report.personal.accounts.map((account) => [account.name, account.balanceInCents]),
        [["Propia", 700]],
    );
    assert.equal(report.personal.netWorthInCents, 700);
    const scoped = await w.balance.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period });
    assert.deepEqual(report.personal, scoped.personal);
    for (const context of [w.people.outsider, w.people.globalAdmin]) {
        const empty = await balance.executePersonal({ context });
        assert.deepEqual(empty.personal.accounts, []);
        assert.equal(empty.personal.netWorthInCents, 0);
    }
});
