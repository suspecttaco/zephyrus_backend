import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import type { DebtWorld } from "./support/personal-debt-http.js";

const monthly = async (w: DebtWorld): Promise<Body> => {
    const reply = await w.call("GET", "/api/v1/reportes/mensual", w.ana);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.data as Body;
};

const personal = async (w: DebtWorld, groupId: string): Promise<Body> => {
    const reply = await w.call("GET", `/api/v1/reportes/balance?grupo=${groupId}`, w.ana);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return (reply.body.data as Body).personal as Body;
};

const distribution = async (w: DebtWorld, groupId: string): Promise<Body> => {
    const reply = await w.call("GET", `/api/v1/reportes/distribucion-gastos?grupo=${groupId}`, w.ana);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return (reply.body.data as Body).personal as Body;
};

void test("R15/R16: gasto 500 con deuda 300 y cobros 100 y 200: gasto intacto, reembolsos 300, neto sin cambio, por cobrar 0 al saldar", async () => {
    await withDebtWorld(async (w, app) => {
        const group = await app.seedGroup(w.ana.user);
        const debit = await w.account(w.ana, AccountType.DEBIT, 2_000);
        await w.movement(w.ana, debit, { type: "INCOME", amountInCents: 1_000, description: "Sueldo" });
        const contact = await w.contact(w.ana);
        const base = await monthly(w);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "Cena",
                amountInCents: 300,
                source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 500, description: "Cena" },
            }),
        );
        const id = String(debt.id);

        let report = await monthly(w);
        assert.equal(report.totalExpensesInCents, 500);
        assert.equal(report.totalIncomeInCents, 3_000);
        assert.equal(report.reimbursementsInCents, 0);
        assert.equal((await personal(w, group.id)).receivableInCents, 300);
        assert.equal((await personal(w, group.id)).receivableDueNowInCents, 300);
        assert.equal((await personal(w, group.id)).cashLoanReceivableInCents, 0);
        assert.equal((await distribution(w, group.id)).totalInCents, 500);

        await w.ok(w.collect(w.ana, id, { amountInCents: 100 }));
        assert.equal((await personal(w, group.id)).receivableInCents, 200);
        await w.ok(w.collect(w.ana, id, { amountInCents: 200 }));

        report = await monthly(w);
        assert.equal(report.totalExpensesInCents, 500);
        assert.equal(report.totalIncomeInCents, 3_000);
        assert.equal(report.reimbursementsInCents, 300);
        assert.equal(report.netInCents, 2_500);
        assert.equal(report.netAfterReimbursementsInCents, 2_800);
        assert.equal(report.netCashInCents, 2_800);
        assert.equal((await personal(w, group.id)).receivableInCents, 0);
        assert.equal((await distribution(w, group.id)).totalInCents, 500);
        assert.equal(base.totalExpensesInCents, 0);
        const row = (report.byAccount as Body[]).find((item) => item.accountId === debit);
        assert.ok(row);
        assert.equal(row.incomeInCents, 3_000);
        assert.equal(row.reimbursementsInCents, 300);
    });
});

void test("R16/R25: prestamo 400 con devoluciones 100 y 300: gastos y neto sin cambio, prestado, devuelto y caja real", async () => {
    await withDebtWorld(async (w, app) => {
        const group = await app.seedGroup(w.ana.user);
        const debit = await w.account(w.ana, AccountType.DEBIT, 2_000);
        await w.movement(w.ana, debit, { type: "INCOME", amountInCents: 1_000, description: "Sueldo" });
        await w.movement(w.ana, debit, {
            type: "EXPENSE",
            amountInCents: 500,
            description: "Super",
            category: "GROCERIES",
        });
        const contact = await w.contact(w.ana);
        const before = await monthly(w);
        assert.equal(before.netInCents, (before.totalIncomeInCents as number) - 500);

        const loan = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "Auto",
                amountInCents: 400,
                source: { type: "CASH_LOAN", accountId: debit },
            }),
        );
        const id = String(loan.id);
        assert.equal(await w.balance(w.ana, debit), 2_100);

        let report = await monthly(w);
        assert.equal(report.totalExpensesInCents, 500);
        assert.equal(report.netInCents, 3_000 - 500);
        assert.equal(report.cashLoansInCents, 400);
        assert.equal(report.loanRepaymentsInCents, 0);
        assert.equal(report.netCashInCents, 2_500 - 400);
        const balance = await personal(w, group.id);
        assert.equal(balance.receivableInCents, 400);
        assert.equal(balance.cashLoanReceivableInCents, 400);
        assert.equal((await distribution(w, group.id)).totalInCents, 500);
        assert.deepEqual(
            ((await distribution(w, group.id)).byCategory as Body[]).map((row) => row.category),
            ["GROCERIES"],
        );

        await w.ok(w.collect(w.ana, id, { amountInCents: 100 }));
        report = await monthly(w);
        assert.equal(report.loanRepaymentsInCents, 100);
        assert.equal(report.reimbursementsInCents, 0);
        assert.equal(report.totalIncomeInCents, 3_000);
        assert.equal(report.netCashInCents, 2_500 - 400 + 100);
        assert.equal((await personal(w, group.id)).receivableInCents, 300);

        await w.ok(w.collect(w.ana, id, { amountInCents: 300 }));
        report = await monthly(w);
        assert.equal(await w.balance(w.ana, debit), 2_500);
        assert.equal(report.loanRepaymentsInCents, 400);
        assert.equal(report.netCashInCents, 2_500);
        assert.equal(report.totalExpensesInCents, 500);
        assert.equal((await personal(w, group.id)).receivableInCents, 0);
        const row = (report.byAccount as Body[]).find((item) => item.accountId === debit);
        assert.ok(row);
        assert.equal(row.cashLoansInCents, 400);
        assert.equal(row.loanRepaymentsInCents, 400);
        assert.equal(row.expensesInCents, 500);
    });
});

void test("R16: una deuda anulada no cuenta como por cobrar y el reporte refleja el cambio sin cache", async () => {
    await withDebtWorld(async (w, app) => {
        const group = await app.seedGroup(w.ana.user);
        const debit = await w.account(w.ana, AccountType.DEBIT, 2_000);
        const contact = await w.contact(w.ana);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "x",
                amountInCents: 100,
                source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 100, description: "g" },
            }),
        );
        assert.equal((await personal(w, group.id)).receivableInCents, 100);
        await w.ok(w.cancel(w.ana, String(debt.id)), 200);
        assert.equal((await personal(w, group.id)).receivableInCents, 0);
        assert.equal((await monthly(w)).totalExpensesInCents, 100);
    });
});
