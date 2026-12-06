import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";

void test("R24/R25: flujo completo de deudas personales sobre el servidor real en memoria", async () => {
    await withDebtWorld(async (w, app) => {
        const group = await app.seedGroup(w.ana.user);
        const debit = await w.account(w.ana, AccountType.DEBIT, 5_000);
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const eva = await w.contact(w.ana, "Eva");
        const leo = await w.contact(w.ana, "Leo");

        const shared = await w.ok(
            w.create(w.ana, {
                contactId: eva,
                concept: "Cena",
                amountInCents: 300,
                source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 500, description: "Cena" },
            }),
        );
        await w.ok(w.collect(w.ana, String(shared.id), { amountInCents: 100 }));
        const settled = await w.ok(w.collect(w.ana, String(shared.id), { amountInCents: 200 }));
        assert.equal((settled.debt as Body).status, "SETTLED");

        const loan = await w.ok(
            w.create(w.ana, {
                contactId: leo,
                concept: "Taxi",
                amountInCents: 400,
                source: { type: "CASH_LOAN", accountId: cash },
            }),
        );
        await w.ok(w.collect(w.ana, String(loan.id), { amountInCents: 100 }));
        assert.equal((await w.cancel(w.ana, String(loan.id))).status, 409);

        await w.ok(
            w.call("POST", "/api/v1/accounts/" + card + "/movements", w.ana, {
                type: "EXPENSE",
                amountInCents: 100,
                category: "OTHER",
                description: "x",
            }),
        );
        const bought = await w.ok(
            w.call("POST", "/api/v1/compras-plazos", w.ana, {
                accountId: card,
                description: "Laptop",
                totalAmountInCents: 3_000,
                totalInstallments: 10,
                monthlyPaymentInCents: 300,
            }),
        );
        const msi = await w.ok(
            w.create(w.ana, {
                contactId: eva,
                concept: "Laptop",
                amountInCents: 1_000,
                source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: bought.id },
            }),
        );
        await w.ok(w.call("POST", `/api/v1/compras-plazos/${String(bought.id)}/pagar`, w.ana), 200);
        assert.equal((await w.get(w.ana, String(msi.id))).body.dueNowInCents, 100);

        const summary = (await w.summary(w.ana)).body;
        assert.equal(summary.status, undefined);
        assert.equal((await w.list(w.ana, "estado=ACTIVE")).body.total, 2);

        const monthly = (await app.call("GET", "/api/v1/reportes/mensual", w.ana)).body.data as Body;
        assert.equal(monthly.reimbursementsInCents, 300);
        assert.equal(monthly.cashLoansInCents, 400);
        assert.equal(monthly.loanRepaymentsInCents, 100);
        const balance = (await app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, w.ana)).body.data as Body;
        assert.equal((balance.personal as Body).cashLoanReceivableInCents, 300);

        assert.equal((await w.get(w.beto, String(shared.id))).status, 404);
        assert.equal((await w.list(w.beto)).body.total, 0);
        assert.equal((await w.create(w.lectorGlobal, {})).status, 403);
        assert.equal((await w.list(undefined)).status, 401);
    });
});
