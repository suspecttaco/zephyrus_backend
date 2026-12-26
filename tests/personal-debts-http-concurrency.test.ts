import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { withDebtWorld } from "./support/personal-debt-http.js";

void test("R13: dos cobros que exceden el saldo: un 201 y un 409, sin pasar de lo adeudado", async () => {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "p",
                amountInCents: 500,
                source: { type: "CASH_LOAN", accountId: cash },
            }),
        );
        const id = String(debt.id);
        const replies = await Promise.all([
            w.collect(w.ana, id, { amountInCents: 300 }),
            w.collect(w.ana, id, { amountInCents: 300 }),
        ]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
        assert.equal((await w.get(w.ana, id)).body.collectedInCents, 300);
        assert.equal(await w.balance(w.ana, cash), 800);
        const incomes = (await w.movements(w.ana, cash)).filter((movement) => movement.type === "INCOME");
        assert.equal(incomes.length, 2);
    });
});

void test("R13: cobro y anulacion simultaneos: un exito y un 409, nunca anulada con cobros", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const contact = await w.contact(w.ana);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "x",
                amountInCents: 100,
                source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 100, description: "g" },
            }),
        );
        const id = String(debt.id);
        const [collected, cancelled] = await Promise.all([
            w.collect(w.ana, id, { amountInCents: 40 }),
            w.cancel(w.ana, id),
        ]);
        assert.equal([collected.status, cancelled.status].filter((status) => status === 409).length, 1);
        const final = (await w.get(w.ana, id)).body;
        if (final.status === "CANCELLED") assert.equal(final.collectedInCents, 0);
        else assert.equal(final.collectedInCents, 40);
    });
});

void test("R13/R14: la misma Idempotency-Key en paralelo produce un solo efecto", async () => {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const body = {
            contactId: contact,
            concept: "p",
            amountInCents: 200,
            source: { type: "CASH_LOAN", accountId: cash },
        };
        const headers = { "Idempotency-Key": "paralela-1234567" };
        const replies = await Promise.all([
            w.create(w.ana, body, headers),
            w.create(w.ana, body, headers),
            w.create(w.ana, body, headers),
        ]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200, 201]);
        assert.equal(await w.balance(w.ana, cash), 800);
        assert.equal((await w.list(w.ana)).body.total, 1);
    });
});

void test("R13: un cobro y el cargo de la compra simultaneos terminan sin 5xx y con saldos coherentes", async () => {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 0);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const bought = await w.ok(
            w.call("POST", "/api/v1/compras-plazos", w.ana, {
                accountId: card,
                description: "Laptop",
                totalAmountInCents: 3_000,
                totalInstallments: 10,
                monthlyPaymentInCents: 300,
            }),
        );
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "Laptop",
                amountInCents: 1_000,
                source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: bought.id },
            }),
        );
        const replies = await Promise.all([
            w.call("POST", `/api/v1/compras-plazos/${String(bought.id)}/adelantar`, w.ana, { count: 1 }),
            w.collect(w.ana, String(debt.id), { amountInCents: 100, accountId: cash }),
        ]);
        assert.ok(replies.every((reply) => reply.status < 500));
        assert.equal(replies[0].status, 200);
        const current = (await w.get(w.ana, String(debt.id))).body;
        const collected = replies[1].status === 201 ? 100 : 0;
        assert.equal(current.collectedInCents, collected);
        assert.equal(current.dueNowInCents, 200 - collected);
    });
});
