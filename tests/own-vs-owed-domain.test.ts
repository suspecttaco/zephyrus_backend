import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { PersonalDebtCancelReason, PersonalDebtOrigin } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import {
    indexActiveDebts,
    owedOfAccount,
    owedOnCharge,
    owedOnInstallment,
    ownShareOf,
} from "../src/domain/own-vs-owed.js";

const NOW = new Date("2026-12-12T18:00:00.000Z");
const ACCOUNT = randomUUID();
const OTHER_ACCOUNT = randomUUID();

function expenseDebt(amount: number, props: { accountId?: string; movementId?: string; collected?: number } = {}) {
    const debt = PersonalDebt.create({
        id: randomUUID(),
        creditorUserId: "u1",
        contactId: randomUUID(),
        concept: "Cena",
        amountInCents: amount,
        origin: PersonalDebtOrigin.MOVEMENT,
        movementId: props.movementId ?? randomUUID(),
        creditorAccountId: props.accountId ?? ACCOUNT,
        date: NOW,
        now: NOW,
    });
    return props.collected ? debt.applyCollection(props.collected, NOW) : debt;
}

function purchaseDebt(purchaseId: string, amount: number, count: number, collected = 0, accountId = ACCOUNT) {
    const debt = PersonalDebt.create({
        id: randomUUID(),
        creditorUserId: "u1",
        contactId: randomUUID(),
        concept: "Laptop",
        amountInCents: amount,
        origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
        purchaseId,
        creditorAccountId: accountId,
        date: NOW,
        installmentCount: count,
        chargedInstallments: 2,
        now: NOW,
    });
    return collected ? debt.applyCollection(collected, NOW) : debt;
}

void test("R2: owedOfAccount suma lo que resta de gasto, compra y prestamo de efectivo; cobro parcial aporta lo que resta", () => {
    const loan = PersonalDebt.create({
        id: randomUUID(),
        creditorUserId: "u1",
        contactId: randomUUID(),
        concept: "Prestamo",
        amountInCents: 30_000,
        origin: PersonalDebtOrigin.CASH_LOAN,
        movementId: randomUUID(),
        creditorAccountId: ACCOUNT,
        date: NOW,
        now: NOW,
    });
    const index = indexActiveDebts([
        expenseDebt(100_000, { collected: 40_000 }),
        purchaseDebt(randomUUID(), 120_000, 6, 20_000),
        loan,
    ]);
    assert.equal(owedOfAccount(index, ACCOUNT), 60_000 + 100_000 + 30_000);
    assert.equal(owedOfAccount(index, OTHER_ACCOUNT), 0);
});

void test("R2: las SETTLED, las CANCELLED y las de otra cuenta no aportan", () => {
    const settled = expenseDebt(5_000, { collected: 5_000 });
    const cancelled = expenseDebt(7_000).cancel(PersonalDebtCancelReason.CREDITOR, NOW);
    const purchaseCancelled = purchaseDebt(randomUUID(), 60_000, 6).cancel(
        PersonalDebtCancelReason.PURCHASE_CANCELLED,
        NOW,
    );
    const elsewhere = expenseDebt(9_000, { accountId: OTHER_ACCOUNT });
    const index = indexActiveDebts([settled, cancelled, purchaseCancelled, elsewhere]);
    assert.equal(owedOfAccount(index, ACCOUNT), 0);
    assert.equal(owedOfAccount(index, OTHER_ACCOUNT), 9_000);
});

void test("R3: ownShareOf tiene piso en 0 y la identidad propia + min(por cobrar, base) = base", () => {
    const table: [number, number, number][] = [
        [510_000, 220_000, 290_000],
        [510_000, 0, 510_000],
        [0, 0, 0],
        [100_000, 100_000, 0],
        [100_000, 250_000, 0],
    ];
    for (const [base, owed, expected] of table) {
        assert.equal(ownShareOf(base, owed), expected, `${String(base)} - ${String(owed)}`);
        assert.equal(ownShareOf(base, owed) + Math.min(owed, base), base);
    }
});

void test("R4: owedOnCharge cruza por movimiento, suma varias deudas y topa en el monto del cargo", () => {
    const movementId = randomUUID();
    const index = indexActiveDebts([
        expenseDebt(60_000, { movementId, collected: 10_000 }),
        expenseDebt(30_000, { movementId }),
        expenseDebt(5_000),
    ]);
    const charge = { movementId, amountInCents: 100_000, installmentPurchaseId: null, installmentNumber: null };
    assert.equal(owedOnCharge(index, charge), 80_000);
    assert.equal(owedOnCharge(index, { ...charge, amountInCents: 50_000 }), 50_000);
    assert.equal(owedOnCharge(index, { ...charge, movementId: randomUUID() }), 0);
});

void test("R4 R5: cuotas redondeadas y cobro FIFO por mensualidad, varias deudas y tope por mensualidad", () => {
    const purchaseId = randomUUID();
    const odd = purchaseDebt(purchaseId, 100_000, 3, 40_000);
    // 100000 / 3 = 33334, 33333, 33333; 40000 cubren la 1 y 6666 de la 2.
    assert.equal(odd.pendingOfInstallment(1), 0);
    assert.equal(odd.pendingOfInstallment(2), 26_667);
    assert.equal(odd.pendingOfInstallment(3), 33_333);
    assert.equal(odd.pendingOfInstallment(4), 0);
    assert.equal(odd.pendingOfInstallment(0), 0);

    const second = purchaseDebt(purchaseId, 60_000, 3);
    const index = indexActiveDebts([odd, second]);
    assert.equal(owedOnInstallment(index, purchaseId, 3, 60_000), 33_333 + 20_000);
    assert.equal(owedOnInstallment(index, purchaseId, 3, 40_000), 40_000);
    assert.equal(owedOnInstallment(index, purchaseId, 7, 40_000), 0);
    assert.equal(owedOnInstallment(index, randomUUID(), 1, 40_000), 0);
    assert.equal(
        owedOnCharge(index, {
            movementId: randomUUID(),
            amountInCents: 99_999,
            installmentPurchaseId: purchaseId,
            installmentNumber: 2,
        }),
        26_667 + 20_000,
    );
});

void test("R12: una suma fuera del rango seguro lanza el error controlado", () => {
    const huge = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    const index = indexActiveDebts([expenseDebt(huge), expenseDebt(huge)]);
    assert.throws(() => owedOfAccount(index, ACCOUNT), DomainValidationError);
});
