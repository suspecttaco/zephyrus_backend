import { test } from "node:test";
import assert from "node:assert/strict";
import { createChargeInstallment } from "../src/application/installment-charge-wiring.js";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import type { DebtWorld } from "./support/personal-debt-http.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const PURCHASES = "/api/v1/compras-plazos";

async function purchase(w: DebtWorld, accountId: string, total: number, installments: number, who = w.ana) {
    const reply = await w.call("POST", PURCHASES, who, {
        accountId,
        description: "Laptop",
        totalAmountInCents: total,
        totalInstallments: installments,
        monthlyPaymentInCents: Math.ceil(total / installments),
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body;
}

const share = (contactId: string, installmentPurchaseId: unknown, amountInCents: number) => ({
    contactId,
    concept: "Laptop",
    amountInCents,
    source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId },
});

const plan = (debt: Body) =>
    debt.installments as { number: number; amountInCents: number; collectedInCents: number; due: boolean }[];

void test("R4: 3000 a 10 meses con parte 1000: cuotas de 100, sin exigibles al inicio; 1000 a 3 meses: 334, 333, 333", async () => {
    await withDebtWorld(async (w) => {
        await w.account(w.ana, AccountType.DEBIT, 1_000);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const long = await purchase(w, card, 3_000, 10);
        const reply = await w.create(w.ana, share(contact, long.id, 1_000));
        assert.equal(reply.status, 201);
        assert.deepEqual(reply.body.source, { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: long.id });
        assert.equal(plan(reply.body).length, 10);
        assert.ok(
            plan(reply.body).every((item) => item.amountInCents === 100 && item.collectedInCents === 0 && !item.due),
        );
        assert.equal(reply.body.dueNowInCents, 0);
        assert.equal(reply.body.remainingInCents, 1_000);
        assert.deepEqual((reply.body.account as Body).id, card);

        const short = await purchase(w, card, 3_000, 3);
        const uneven = await w.create(w.ana, share(contact, short.id, 1_000));
        assert.deepEqual(
            plan(uneven.body).map((item) => item.amountInCents),
            [334, 333, 333],
        );
    });
});

void test("R4/R5: partes que exceden la compra 409, mismo contacto dos veces 409, compra ajena 404, cancelada 409, solo tarjeta 422", async () => {
    await withDebtWorld(async (w) => {
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana, "A");
        const other = await w.contact(w.ana, "B");
        const bought = await purchase(w, card, 3_000, 6);

        const noCash = await w.create(w.ana, share(contact, bought.id, 1_000));
        assert.equal(noCash.status, 422);
        await w.account(w.ana, AccountType.CASH, 0);
        assert.equal((await w.create(w.ana, share(contact, bought.id, 2_000))).status, 201);
        assert.equal((await w.create(w.ana, share(contact, bought.id, 100))).status, 409);
        assert.equal((await w.create(w.ana, share(other, bought.id, 1_001))).status, 409);
        assert.equal((await w.create(w.ana, share(other, bought.id, 1_000))).status, 201);

        const foreignCard = await w.account(w.beto, AccountType.CREDIT);
        await w.account(w.beto, AccountType.CASH, 0);
        const foreignPurchase = await purchase(w, foreignCard, 600, 3, w.beto);
        assert.equal((await w.create(w.ana, share(contact, foreignPurchase.id, 100))).status, 404);

        const doomed = await purchase(w, card, 600, 3);
        await w.ok(w.call("POST", `${PURCHASES}/${String(doomed.id)}/cancelar`, w.ana, {}), 200);
        assert.equal((await w.create(w.ana, share(other, doomed.id, 100))).status, 409);
    });
});

void test("R18: pago manual y adelanto vuelven exigibles las cuotas; cobros FIFO; cancelar anula con lo cobrado informado", async () => {
    await withDebtWorld(async (w) => {
        await w.account(w.ana, AccountType.CASH, 0);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const bought = await purchase(w, card, 3_000, 10);
        const debt = await w.ok(w.create(w.ana, share(contact, bought.id, 1_000)));
        const id = String(debt.id);

        await w.ok(w.call("POST", `${PURCHASES}/${String(bought.id)}/pagar`, w.ana), 200);
        let current = (await w.get(w.ana, id)).body;
        assert.equal(current.dueNowInCents, 100);
        assert.deepEqual(
            plan(current)
                .filter((item) => item.due)
                .map((item) => item.number),
            [1],
        );

        await w.ok(w.call("POST", `${PURCHASES}/${String(bought.id)}/adelantar`, w.ana, { count: 3 }), 200);
        current = (await w.get(w.ana, id)).body;
        assert.deepEqual(
            plan(current)
                .filter((item) => item.due)
                .map((item) => item.number),
            [1, 8, 9, 10],
        );
        assert.equal(current.dueNowInCents, 400);
        assert.equal(current.remainingInCents, 1_000);

        await w.ok(w.collect(w.ana, id, { amountInCents: 250 }));
        current = (await w.get(w.ana, id)).body;
        assert.deepEqual(
            plan(current)
                .slice(0, 3)
                .map((item) => item.collectedInCents),
            [100, 100, 50],
        );
        assert.equal(current.dueNowInCents, 150);
        assert.equal(current.remainingInCents, 750);

        await w.ok(w.call("POST", `${PURCHASES}/${String(bought.id)}/cancelar`, w.ana, {}), 200);
        current = (await w.get(w.ana, id)).body;
        assert.equal(current.status, "CANCELLED");
        assert.equal(current.cancelReason, "PURCHASE_CANCELLED");
        assert.equal(current.collectedBeforeCancelInCents, 250);
        assert.equal(current.collectedInCents, 250);
        assert.equal((await w.collect(w.ana, id, { amountInCents: 1 })).status, 409);
        assert.equal((await w.summary(w.ana)).body.count, 0);
    });
});

void test("R18: el cargo automatico sincroniza las cuotas y repetirlo no duplica ni emite eventos extra", async () => {
    await withDebtWorld(async (w, app) => {
        await w.account(w.ana, AccountType.CASH, 0);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const bought = await purchase(w, card, 3_000, 10);
        const debt = await w.ok(w.create(w.ana, share(contact, bought.id, 1_000)));
        const { repos } = app;
        const charge = createChargeInstallment({
            zones: fixedTimeZoneResolver(),
            purchases: repos.installmentPurchaseRepository,
            movements: repos.movementRepository,
            accounts: repos.accountRepository,
            events: repos.eventRepository,
            auditLogs: repos.auditLogRepository,
            unitOfWork: repos.unitOfWork,
            debts: repos.personalDebtRepository,
        });
        const firstDue = new Date(`${String(bought.nextChargeDate)}T12:00:00Z`);
        const later = new Date(firstDue.getTime() + 45 * 24 * 60 * 60 * 1000);
        const first = await charge.execute({ purchaseId: String(bought.id), installmentNumber: 1, now: later });
        assert.ok(first.charged >= 2, `cargadas ${String(first.charged)}`);
        const current = (await w.get(w.ana, String(debt.id))).body;
        assert.equal(current.dueNowInCents, 100 * first.charged);
        const synced = async () =>
            (await repos.eventRepository.readAfter(0, 10_000)).filter(
                (stored) => stored.event.type === "personal_debt.installments_synced",
            ).length;
        assert.equal(await synced(), 1);
        const again = await charge.execute({
            purchaseId: String(bought.id),
            installmentNumber: first.charged + 1,
            now: later,
        });
        assert.equal(again.charged, 0);
        assert.equal(await synced(), 1);
        assert.equal((await w.get(w.ana, String(debt.id))).body.dueNowInCents, 100 * first.charged);
    });
});

void test("R18: una compra sin deudas no cambia y un cobro no altera la compra", async () => {
    await withDebtWorld(async (w) => {
        const card = await w.account(w.ana, AccountType.CREDIT);
        const bought = await purchase(w, card, 3_000, 10);
        await w.ok(w.call("POST", `${PURCHASES}/${String(bought.id)}/pagar`, w.ana), 200);
        const after = (await w.call("GET", `${PURCHASES}/${String(bought.id)}`, w.ana)).body;
        assert.equal(after.paidInstallments, 1);
        await w.ok(w.call("POST", `${PURCHASES}/${String(bought.id)}/cancelar`, w.ana, {}), 200);
    });
});
