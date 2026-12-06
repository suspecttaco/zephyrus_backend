import { test } from "node:test";
import assert from "node:assert/strict";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { civilToIso, type CivilDate } from "../src/domain/civil-date.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { InvalidInstallmentPurchaseError } from "../src/domain/errors.js";

const day = (year: number, month: number, date: number): CivilDate => ({ year, month, day: date });
const iso = (date: CivilDate | null): string | null => (date === null ? null : civilToIso(date));

function scheduled(
    chargeDay: number,
    today: CivilDate,
    cycle: PurchaseCycle = PurchaseCycle.NEXT,
    overrides: Partial<Parameters<typeof InstallmentPurchase.create>[0]> = {},
): InstallmentPurchase {
    return purchase({ schedule: { chargeDay, today, cycle }, ...overrides });
}

function purchase(overrides: Partial<Parameters<typeof InstallmentPurchase.create>[0]> = {}): InstallmentPurchase {
    return InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: crypto.randomUUID(),
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 1_000,
        ...overrides,
    });
}

void test("R2: create rechaza montos o mensualidades no enteros con InvalidInstallmentPurchaseError", () => {
    assert.throws(() => purchase({ monthlyPaymentInCents: 10.5 }), InvalidInstallmentPurchaseError);
    assert.throws(() => purchase({ totalAmountInCents: 100.25 }), InvalidInstallmentPurchaseError);
    assert.throws(() => purchase({ totalInstallments: 2.5 }), InvalidInstallmentPurchaseError);
});

void test("R2: create rechaza NaN e Infinity", () => {
    assert.throws(() => purchase({ monthlyPaymentInCents: Number.NaN }), InvalidInstallmentPurchaseError);
    assert.throws(() => purchase({ totalAmountInCents: Number.NaN }), InvalidInstallmentPurchaseError);
    assert.throws(() => purchase({ totalInstallments: Number.POSITIVE_INFINITY }), InvalidInstallmentPurchaseError);
});

void test("R2: create rechaza mensualidad por plazos fuera del rango entero seguro", () => {
    assert.throws(
        () => purchase({ monthlyPaymentInCents: Number.MAX_SAFE_INTEGER, totalInstallments: 2 }),
        /safe integers/,
    );
});

void test("R14: create conserva los rechazos de plazos y mensualidad no positivos", () => {
    assert.throws(() => purchase({ totalInstallments: 0 }), /totalInstallments must be > 0/);
    assert.throws(() => purchase({ monthlyPaymentInCents: 0 }), /monthlyPayment must be > 0/);
});

void test("R8: contadores y deuda restante cambian al pagar y adelantar", () => {
    const item = purchase();
    assert.equal(item.remainingInstallments, 12);
    assert.equal(item.remainingDebt.amountInCents, 12_000);
    item.chargeNext();
    assert.equal(item.paidInstallments, 1);
    assert.equal(item.remainingInstallments, 11);
    assert.equal(item.remainingDebt.amountInCents, 11_000);
    item.advanceInstallments(3);
    assert.equal(item.advancedInstallments, 3);
    assert.equal(item.remainingInstallments, 8);
    assert.equal(item.remainingDebt.amountInCents, 8_000);
    assert.equal(item.isActive, true);
});

void test("R8: liquidar la compra la desactiva y rechaza pagos y adelantos posteriores", () => {
    const item = purchase({ totalInstallments: 2, totalAmountInCents: 2_000 });
    item.chargeNext();
    item.advanceInstallments(1);
    assert.equal(item.remainingInstallments, 0);
    assert.equal(item.isActive, false);
    assert.throws(() => {
        item.chargeNext();
    }, InvalidInstallmentPurchaseError);
    assert.throws(() => {
        item.advanceInstallments(1);
    }, InvalidInstallmentPurchaseError);
});

void test("R6: assertCanAdvance rechaza cero, decimal y exceso de pendientes", () => {
    const item = purchase({ totalInstallments: 3, totalAmountInCents: 3_000 });
    assert.throws(() => {
        item.assertCanAdvance(0);
    }, InvalidInstallmentPurchaseError);
    assert.throws(() => {
        item.assertCanAdvance(1.5);
    }, InvalidInstallmentPurchaseError);
    assert.throws(() => {
        item.assertCanAdvance(4);
    }, /only 3 remaining/);
    assert.doesNotThrow(() => {
        item.assertCanAdvance(3);
    });
});

void test("R5: create fija chargeDay y la primera fecha segun el ciclo", () => {
    const next = scheduled(13, day(2026, 12, 13));
    assert.equal(next.chargeDay, 13);
    assert.equal(iso(next.nextChargeDate), "2027-01-13");
    assert.equal(iso(scheduled(13, day(2026, 12, 13), PurchaseCycle.CLOSING).nextChargeDate), "2026-12-13");
    assert.equal(iso(scheduled(13, day(2026, 12, 11)).nextChargeDate), "2026-12-13");
    assert.equal(next.status, "ACTIVE");
});

void test("R5: sin calendario nextChargeDate es null y chargeDay sale del dia del alta", () => {
    const legacy = purchase();
    assert.equal(legacy.nextChargeDate, null);
    assert.ok(legacy.chargeDay >= 1 && legacy.chargeDay <= 31);
});

void test("R5: chargeNext numera la mensualidad y avanza la fecha desde el cargo previo", () => {
    const item = scheduled(31, day(2026, 12, 20));
    assert.equal(iso(item.nextChargeDate), "2026-12-31");
    const first = item.chargeNext();
    assert.deepEqual({ number: first.number, date: iso(first.chargeDate) }, { number: 1, date: "2026-12-31" });
    assert.equal(iso(item.nextChargeDate), "2027-01-31");
    item.chargeNext();
    assert.equal(iso(item.nextChargeDate), "2027-02-28");
    assert.equal(item.paidInstallments, 2);
});

void test("R12: la ultima mensualidad liquida: SETTLED, inactiva y sin fecha", () => {
    const item = scheduled(13, day(2026, 12, 1), PurchaseCycle.NEXT, {
        totalInstallments: 2,
        totalAmountInCents: 2_000,
    });
    item.chargeNext();
    assert.equal(item.status, "ACTIVE");
    item.chargeNext();
    assert.equal(item.status, "SETTLED");
    assert.equal(item.isActive, false);
    assert.equal(item.nextChargeDate, null);
    assert.equal(item.remainingInstallments, 0);
});

void test("R12: adelantar todo liquida y cancelar deja CANCELLED sin fecha", () => {
    const advanced = scheduled(13, day(2026, 12, 1));
    advanced.advanceInstallments(12);
    assert.equal(advanced.status, "SETTLED");
    assert.equal(advanced.nextChargeDate, null);

    const cancelled = scheduled(13, day(2026, 12, 1));
    cancelled.chargeNext();
    cancelled.cancel();
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(cancelled.nextChargeDate, null);
    assert.equal(cancelled.remainingInstallments, 11);
});

void test("R5: adelantar parte del plan no mueve la fecha del proximo cargo", () => {
    const item = scheduled(13, day(2026, 12, 1));
    item.advanceInstallments(3);
    assert.equal(iso(item.nextChargeDate), "2026-12-13");
    assert.equal(item.remainingInstallments, 9);
});

void test("R11: isCycleCharged compara la fecha con el proximo corte", () => {
    const item = scheduled(13, day(2026, 12, 11));
    assert.equal(item.isCycleCharged(13, day(2026, 12, 11)), false);
    item.chargeNext();
    assert.equal(iso(item.nextChargeDate), "2027-01-13");
    assert.equal(item.isCycleCharged(13, day(2026, 12, 11)), true);
    assert.equal(item.isCycleCharged(13, day(2026, 12, 13)), true);
    assert.equal(item.isCycleCharged(13, day(2026, 12, 14)), false);
    assert.equal(purchase().isCycleCharged(13, day(2026, 12, 11)), false);
});

void test("R7: isChargeDue exige activa, fecha y que hoy la alcance", () => {
    const item = scheduled(13, day(2026, 12, 11));
    assert.equal(item.isChargeDue(day(2026, 12, 12)), false);
    assert.equal(item.isChargeDue(day(2026, 12, 13)), true);
    assert.equal(item.isChargeDue(day(2027, 3, 1)), true);
    assert.equal(purchase().isChargeDue(day(2027, 3, 1)), false);
});

void test("R7: initializeSchedule solo sirve en compras activas sin calendario", () => {
    const legacy = purchase();
    legacy.initializeSchedule(day(2027, 1, 13));
    assert.equal(iso(legacy.nextChargeDate), "2027-01-13");
    assert.throws(() => {
        legacy.initializeSchedule(day(2027, 2, 13));
    }, /already set/);
    const cancelled = purchase();
    cancelled.cancel();
    assert.throws(() => {
        cancelled.initializeSchedule(day(2027, 1, 13));
    }, InvalidInstallmentPurchaseError);
});

void test("R5: clone y restore conservan chargeDay y nextChargeDate", () => {
    const item = scheduled(20, day(2026, 12, 11));
    const copy = item.clone();
    copy.chargeNext();
    assert.equal(iso(item.nextChargeDate), "2026-12-20");
    assert.equal(iso(copy.nextChargeDate), "2027-01-20");
    assert.equal(copy.chargeDay, 20);
    const restored = InstallmentPurchase.restore({
        id: item.id,
        accountId: item.accountId,
        description: item.description,
        totalAmount: item.totalAmount,
        totalInstallments: 12,
        paidInstallments: 0,
        advancedInstallments: 0,
        monthlyPayment: item.monthlyPayment,
        active: true,
        chargeDay: 20,
        nextChargeDate: day(2026, 12, 20),
        startDate: item.startDate,
        createdAt: item.createdAt,
    });
    assert.equal(iso(restored.nextChargeDate), "2026-12-20");
    assert.equal(restored.chargeDay, 20);
});

void test("R5: chargeDay fuera de 1..31 se rechaza", () => {
    assert.throws(() => scheduled(0, day(2026, 12, 11)), InvalidInstallmentPurchaseError);
    assert.throws(() => scheduled(32, day(2026, 12, 11)), InvalidInstallmentPurchaseError);
});
