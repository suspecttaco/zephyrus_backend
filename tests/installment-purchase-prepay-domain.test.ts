import { test } from "node:test";
import { chargeNextOn } from "./support/charge-next-installment.js";
import assert from "node:assert/strict";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { InvalidInstallmentPurchaseError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

function plan(total = 3_000, installments = 10, monthly = 300): InstallmentPurchase {
    return InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: crypto.randomUUID(),
        description: "Laptop",
        totalAmountInCents: total,
        totalInstallments: installments,
        monthlyPaymentInCents: monthly,
        schedule: { chargeDay: 10, today: { year: 2026, month: 1, day: 1 }, cycle: null },
    });
}

const cents = (value: number): Money => Money.fromCents(value);

function state(purchase: InstallmentPurchase): Record<string, number> {
    return {
        remaining: purchase.remainingInstallments,
        advanced: purchase.advancedInstallments,
        partial: purchase.partialPaidInCents,
        debt: purchase.remainingDebt.amountInCents,
        next: purchase.nextChargeAmount.amountInCents,
        max: purchase.maxPrepayable.amountInCents,
    };
}

void test("R1/R6: 3000 a 10 meses con adelanto de 2600 deja 8 mensualidades y un abono de 200", () => {
    const purchase = plan();
    const result = purchase.prepayAmount(cents(2_600));
    assert.deepEqual(result, { appliedInstallments: 8, partialPaidInCents: 200 });
    assert.deepEqual(state(purchase), { remaining: 2, advanced: 8, partial: 200, debt: 400, next: 300, max: 100 });
});

void test("R6: tras el adelanto de 2600 el primer cargo es de 300 y el segundo de 100", () => {
    const purchase = plan();
    purchase.prepayAmount(cents(2_600));
    assert.equal(purchase.nextChargeAmount.amountInCents, 300);
    chargeNextOn(purchase);
    assert.deepEqual(state(purchase), { remaining: 1, advanced: 8, partial: 200, debt: 100, next: 100, max: 0 });
    chargeNextOn(purchase);
    assert.equal(purchase.status, "SETTLED");
    assert.equal(purchase.partialPaidInCents, 0);
    assert.equal(purchase.remainingDebt.amountInCents, 0);
});

void test("R1: tabla de aplicaciones", () => {
    const cases: { x: number; k: number; p: number }[] = [
        { x: 300, k: 1, p: 0 },
        { x: 1, k: 0, p: 1 },
        { x: 299, k: 0, p: 299 },
        { x: 600, k: 2, p: 0 },
        { x: 2_700, k: 9, p: 0 },
        { x: 2_699, k: 8, p: 299 },
    ];
    for (const { x, k, p } of cases) {
        const purchase = plan();
        assert.deepEqual(
            purchase.prepayAmount(cents(x)),
            { appliedInstallments: k, partialPaidInCents: p },
            `x=${String(x)}`,
        );
        assert.equal(purchase.remainingInstallments, 10 - k);
    }
});

void test("R3: el maximo adelantable deja solo la vigente y mas un centavo es conflicto", () => {
    const purchase = plan();
    assert.equal(purchase.maxPrepayable.amountInCents, 2_700);
    assert.throws(() => purchase.prepayAmount(cents(2_701)), InvalidInstallmentPurchaseError);
    assert.deepEqual(state(plan()), { remaining: 10, advanced: 0, partial: 0, debt: 3_000, next: 300, max: 2_700 });
    purchase.prepayAmount(cents(2_700));
    assert.deepEqual(state(purchase), { remaining: 1, advanced: 9, partial: 0, debt: 300, next: 300, max: 0 });
    assert.equal(purchase.isActive, true);
});

void test("R3: con una sola mensualidad restante todo adelanto por monto es conflicto", () => {
    const purchase = plan(300, 1, 300);
    assert.equal(purchase.maxPrepayable.amountInCents, 0);
    assert.throws(() => purchase.prepayAmount(cents(1)), /maximum is 0/);
});

void test("R1: montos no validos y compra inactiva lanzan InvalidInstallmentPurchaseError", () => {
    for (const bad of [0, -5]) {
        assert.throws(() => plan().prepayAmount(cents(bad)), InvalidInstallmentPurchaseError);
    }
    const fractional = plan();
    assert.throws(() => {
        fractional.assertCanPrepayAmount({ amountInCents: 10.5 } as Money);
    }, InvalidInstallmentPurchaseError);
    const cancelled = plan();
    cancelled.cancel();
    assert.equal(cancelled.maxPrepayable.amountInCents, 0);
    assert.throws(() => cancelled.prepayAmount(cents(100)), /not active/);
});

void test("R1: un fallo no modifica la compra", () => {
    const purchase = plan();
    purchase.prepayAmount(cents(250));
    const before = state(purchase);
    assert.throws(() => purchase.prepayAmount(cents(9_999)), InvalidInstallmentPurchaseError);
    assert.deepEqual(state(purchase), before);
});

void test("R1: abonos acumulados 250 + 250 con m = 300 dan k = 1 y p = 200", () => {
    const purchase = plan();
    purchase.prepayAmount(cents(250));
    assert.equal(purchase.partialPaidInCents, 250);
    const second = purchase.prepayAmount(cents(250));
    assert.deepEqual(second, { appliedInstallments: 1, partialPaidInCents: 200 });
    assert.equal(purchase.advancedInstallments, 1);
});

void test("R1: abonos 100 + 100 + 100 dan k = 1 y p = 0", () => {
    const purchase = plan();
    for (let i = 0; i < 3; i += 1) purchase.prepayAmount(cents(100));
    assert.deepEqual(state(purchase), { remaining: 9, advanced: 1, partial: 0, debt: 2_700, next: 300, max: 2_400 });
});

void test("R5: adelantar por count con parcial cuesta m * count - p y deja p = 0", () => {
    const purchase = plan();
    purchase.prepayAmount(cents(250));
    assert.equal(purchase.advanceCost(3).amountInCents, 650);
    purchase.advanceInstallments(3);
    assert.deepEqual(state(purchase), { remaining: 7, advanced: 3, partial: 0, debt: 2_100, next: 300, max: 1_800 });
});

void test("R5: adelantar todas las restantes con parcial liquida y cuesta la deuda", () => {
    const purchase = plan();
    purchase.prepayAmount(cents(2_600));
    assert.equal(purchase.advanceCost(2).amountInCents, purchase.remainingDebt.amountInCents);
    purchase.advanceInstallments(2);
    assert.equal(purchase.status, "SETTLED");
    assert.equal(purchase.partialPaidInCents, 0);
});

void test("R1: clone y restore conservan el abono parcial; restore sin dato usa 0", () => {
    const purchase = plan();
    purchase.prepayAmount(cents(250));
    assert.equal(purchase.clone().partialPaidInCents, 250);
    const base = {
        id: crypto.randomUUID(),
        accountId: crypto.randomUUID(),
        description: "x",
        totalAmount: cents(3_000),
        totalInstallments: 10,
        paidInstallments: 0,
        advancedInstallments: 0,
        monthlyPayment: cents(300),
        active: true,
        startDate: new Date(),
        createdAt: new Date(),
    };
    assert.equal(InstallmentPurchase.restore(base).partialPaidInCents, 0);
    assert.equal(InstallmentPurchase.restore({ ...base, partialPaidInCents: 120 }).remainingDebt.amountInCents, 2_880);
    assert.throws(
        () => InstallmentPurchase.restore({ ...base, partialPaidInCents: 300 }),
        InvalidInstallmentPurchaseError,
    );
    assert.throws(
        () => InstallmentPurchase.restore({ ...base, partialPaidInCents: -1 }),
        InvalidInstallmentPurchaseError,
    );
});

void test("R1: el adelanto por monto no mueve nextChargeDate ni el estado", () => {
    const purchase = plan();
    const date = purchase.nextChargeDate;
    purchase.prepayAmount(cents(2_600));
    assert.deepEqual(purchase.nextChargeDate, date);
    assert.equal(purchase.status, "ACTIVE");
});

function lcg(seed: number): () => number {
    let value = seed;
    return () => {
        value = (value * 1_664_525 + 1_013_904_223) % 4_294_967_296;
        return value / 4_294_967_296;
    };
}

void test("R1/R7: para secuencias aleatorias cargado total + deuda == m * total y 0 <= p < m", () => {
    const random = lcg(46);
    for (let run = 0; run < 300; run += 1) {
        const installments = 2 + Math.floor(random() * 24);
        const monthly = 1 + Math.floor(random() * 900);
        const purchase = plan(monthly * installments, installments, monthly);
        let charged = 0;
        for (let step = 0; step < 40 && purchase.isActive; step += 1) {
            const roll = random();
            if (roll < 0.55) {
                const max = purchase.maxPrepayable.amountInCents;
                if (max > 0) {
                    const amount = 1 + Math.floor(random() * max);
                    const debt = purchase.remainingDebt.amountInCents;
                    purchase.prepayAmount(cents(amount));
                    assert.equal(purchase.remainingDebt.amountInCents, debt - amount);
                    charged += amount;
                } else {
                    assert.throws(() => purchase.prepayAmount(cents(1)), InvalidInstallmentPurchaseError);
                }
            } else if (roll < 0.8) {
                charged += purchase.nextChargeAmount.amountInCents;
                chargeNextOn(purchase);
            } else {
                const count = 1 + Math.floor(random() * purchase.remainingInstallments);
                charged += purchase.advanceCost(count).amountInCents;
                purchase.advanceInstallments(count);
            }
            assert.equal(charged + purchase.remainingDebt.amountInCents, monthly * installments);
            assert.ok(purchase.partialPaidInCents >= 0 && purchase.partialPaidInCents < monthly);
            assert.ok(purchase.remainingDebt.amountInCents >= 0);
        }
    }
});
