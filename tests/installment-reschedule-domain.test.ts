import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertPurchasePostingRange } from "../src/application/posting-info.js";
import { DomainEventType, aggregateOf } from "../src/domain/domain-event-types.js";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, MovementType, PurchaseCycle } from "../src/domain/enums.js";
import { BusinessConflictError, FieldValidationError, InstallmentRescheduleError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";
import { ZONE, civil, noon } from "./support/reschedule-world.js";

function purchase(overrides: Partial<Parameters<typeof InstallmentPurchase.restore>[0]> = {}): InstallmentPurchase {
    return InstallmentPurchase.restore({
        id: randomUUID(),
        accountId: randomUUID(),
        description: "Laptop",
        totalAmount: Money.fromCents(3_000),
        totalInstallments: 3,
        paidInstallments: 3,
        advancedInstallments: 0,
        monthlyPayment: Money.fromCents(1_000),
        active: false,
        startDate: noon("2026-12-01"),
        createdAt: noon("2026-12-01"),
        ...overrides,
    });
}

void test("R1: la compra sin fecha de asiento queda en null y el alta la programa en la indicada", () => {
    assert.equal(purchase().postedDate, null);
    const scheduled = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: randomUUID(),
        description: "Laptop",
        totalAmountInCents: 3_000,
        totalInstallments: 3,
        monthlyPaymentInCents: 1_000,
        startDate: noon("2026-12-25"),
        schedule: {
            chargeDay: 18,
            today: civil("2026-12-25"),
            cycle: PurchaseCycle.NEXT,
            postedDate: civil("2026-12-30"),
        },
    });
    assert.deepEqual(scheduled.postedDate, civil("2026-12-30"));
    assert.deepEqual(scheduled.nextChargeDate, civil("2026-12-30"));
    assert.equal(scheduled.startDate.toISOString(), "2026-12-25T18:00:00.000Z");
    assert.deepEqual(scheduled.clone().postedDate, civil("2026-12-30"));
});

void test("R9: reschedule reactiva una liquidada por cargos y rechaza cancelada o con adelanto", () => {
    const settled = purchase();
    settled.reschedule({ postedDate: civil("2026-12-10"), paidInstallments: 1, nextChargeDate: civil("2027-01-18") });
    assert.equal(settled.status, "ACTIVE");
    assert.equal(settled.paidInstallments, 1);
    assert.equal(settled.remainingDebt.amountInCents, 2_000);

    for (const [blocked, message] of [
        [purchase({ paidInstallments: 1 }), "the purchase is cancelled"],
        [purchase({ paidInstallments: 2, advancedInstallments: 1 }), "the purchase has advanced installments"],
        [
            purchase({ paidInstallments: 1, partialPaidInCents: 10, active: true }),
            "the purchase has advanced installments",
        ],
    ] as const) {
        assert.throws(
            () => {
                blocked.reschedule({ postedDate: null, paidInstallments: 0, nextChargeDate: null });
            },
            (error: unknown) => error instanceof InstallmentRescheduleError && error.message === message,
        );
    }
    assert.ok(new InstallmentRescheduleError("x") instanceof BusinessConflictError);
});

void test("R5: deshacer un cargo baja el saldo y sube la reserva sin reembolso ni tope de limite", () => {
    const account = Account.create({
        id: randomUUID(),
        userId: randomUUID(),
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000,
        cutOffDay: 18,
    });
    account.unchargeInstallment(Money.fromCents(5_000));
    assert.equal(account.currentBalance.amountInCents, -5_000);
    assert.equal(account.installmentReserved.amountInCents, 5_000);
    assert.equal(account.balanceInFavor.amountInCents, 5_000);
});

void test("R4, R11: el movimiento movido conserva id, alta y numero y pierde la marca historica", () => {
    const original = Movement.restore({
        id: randomUUID(),
        accountId: randomUUID(),
        destinationAccountId: null,
        type: MovementType.EXPENSE,
        amount: Money.fromCents(1_000),
        category: null,
        description: "Cargo",
        date: noon("2026-12-01"),
        createdAt: noon("2026-12-01"),
        installmentPurchaseId: randomUUID(),
        billedAtCutOff: true,
    });
    const moved = original.rescheduled(noon("2026-12-18"), 2);
    assert.deepEqual(
        [moved.id, moved.createdAt, moved.installmentNumber, moved.billedAtCutOff, moved.postedDate],
        [original.id, original.createdAt, 2, false, null],
    );
    assert.equal(moved.date.toISOString(), "2026-12-18T18:00:00.000Z");
});

void test("R3: el rango va de 30 dias antes a 30 despues del dia de compra en la zona del dueno", () => {
    // 04:00Z del 26 es todavia 25 en Ciudad de Mexico.
    const start = new Date("2026-12-26T04:00:00Z");
    for (const iso of ["2026-11-25", "2026-12-25", "2027-01-24"]) {
        assert.doesNotThrow(() => {
            assertPurchasePostingRange(start, civil(iso), ZONE);
        }, iso);
    }
    assert.doesNotThrow(() => {
        assertPurchasePostingRange(start, null, ZONE);
    });
    for (const [iso, side] of [
        ["2026-11-24", "before"],
        ["2027-01-25", "after"],
    ]) {
        assert.throws(
            () => {
                assertPurchasePostingRange(start, civil(iso), ZONE);
            },
            (error: unknown) =>
                error instanceof FieldValidationError &&
                error.field === "postedDate" &&
                error.message === `postedDate cannot be more than 30 days ${side} the purchase date`,
        );
    }
});

void test("R14: el tipo de evento nuevo pertenece al agregado de compras", () => {
    assert.equal(aggregateOf(DomainEventType.INSTALLMENT_PURCHASE_RESCHEDULED), "installment_purchase");
});
