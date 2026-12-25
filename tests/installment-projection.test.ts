import { test } from "node:test";
import { chargeNextOn } from "./support/charge-next-installment.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { civilToIso } from "../src/domain/civil-date.js";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType, PurchaseCycle } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { scheduledInstallmentCharges } from "../src/application/installment-projection.js";

const card = Account.create({
    id: randomUUID(),
    userId: randomUUID(),
    name: "Azul",
    type: AccountType.CREDIT,
    creditLimitInCents: 5_000_000,
    cutOffDay: 15,
});
const cycleCard = { cutOffDay: 15, cutOffDayPurchaseCycle: PurchaseCycle.NEXT, paymentDueDays: null };

function purchase(total: number, charged: number, monthly = 1_000): InstallmentPurchase {
    const created = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: total * monthly,
        totalInstallments: total,
        monthlyPaymentInCents: monthly,
        schedule: { chargeDay: 15, today: { year: 2026, month: 10, day: 1 }, cycle: null },
    });
    for (let index = 0; index < charged; index += 1) chargeNextOn(created, 15);
    return created;
}

void test("R14: include returns every remaining charge with its number, date and the monthly amount", () => {
    const charges = scheduledInstallmentCharges(cycleCard, purchase(6, 2), () => "include");
    assert.deepEqual(
        charges.map((charge) => [charge.installmentNumber, civilToIso(charge.chargeDate), charge.amountInCents]),
        [
            [3, "2026-12-15", 1_000],
            [4, "2027-01-15", 1_000],
            [5, "2027-02-15", 1_000],
            [6, "2027-03-15", 1_000],
        ],
    );
    assert.ok(charges.every((charge) => charge.totalInstallments === 6));
});

void test("R14: the last charge discounts the partial prepayment", () => {
    const created = purchase(6, 2);
    created.prepayAmount(Money.fromCents(400));
    const charges = scheduledInstallmentCharges(cycleCard, created, () => "include");
    assert.deepEqual(
        charges.map((charge) => charge.amountInCents),
        [1_000, 1_000, 1_000, 600],
    );
});

void test("R14: stop ends the iteration and skip omits a charge without ending it", () => {
    const seen: string[] = [];
    const stopped = scheduledInstallmentCharges(cycleCard, purchase(6, 2), ({ chargeDate, cycle }) => {
        seen.push(`${civilToIso(chargeDate)}>${civilToIso(cycle)}`);
        return civilToIso(chargeDate) >= "2027-01-15" ? "stop" : "include";
    });
    assert.deepEqual(
        stopped.map((charge) => charge.installmentNumber),
        [3],
    );
    assert.deepEqual(seen, ["2026-12-15>2027-01-15", "2027-01-15>2027-02-15"]);
    const skipped = scheduledInstallmentCharges(cycleCard, purchase(6, 2), ({ chargeDate }) =>
        civilToIso(chargeDate) === "2027-01-15" ? "skip" : "include",
    );
    assert.deepEqual(
        skipped.map((charge) => charge.installmentNumber),
        [3, 5, 6],
    );
});

void test("R14: a purchase without a schedule or a settled one projects nothing", () => {
    const unscheduled = InstallmentPurchase.restore({
        id: randomUUID(),
        accountId: card.id,
        description: "Viejo",
        totalAmount: Money.fromCents(6_000),
        totalInstallments: 6,
        paidInstallments: 0,
        advancedInstallments: 0,
        partialPaidInCents: 0,
        monthlyPayment: Money.fromCents(1_000),
        active: true,
        chargeDay: 15,
        nextChargeDate: null,
        startDate: new Date("2026-10-01T00:00:00Z"),
        createdAt: new Date("2026-10-01T00:00:00Z"),
    });
    assert.deepEqual(
        scheduledInstallmentCharges(cycleCard, unscheduled, () => "include"),
        [],
    );
    const cancelled = purchase(6, 2);
    cancelled.cancel();
    assert.deepEqual(
        scheduledInstallmentCharges(cycleCard, cancelled, () => "include"),
        [],
    );
});

void test("R14: a 360-installment purchase is capped at 360 steps", () => {
    const long = purchase(360, 0);
    assert.equal(scheduledInstallmentCharges(cycleCard, long, () => "include").length, 360);
});
