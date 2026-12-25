import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, civilToIso, type CivilDate } from "../src/domain/civil-date.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { cycleContaining, nextCycleOpening } from "../src/domain/statement-cycle.js";

const day = (year: number, month: number, date: number): CivilDate => ({ year, month, day: date });

const card = (cutOffDay: number, cycle: PurchaseCycle) => ({
    cutOffDay,
    cutOffDayPurchaseCycle: cycle,
    paymentDueDays: null,
});

function plan(chargeDay: number, boughtOn: CivilDate, cycle: PurchaseCycle | null, total = 6): InstallmentPurchase {
    return InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: crypto.randomUUID(),
        description: "Laptop",
        totalAmountInCents: total * 1_000,
        totalInstallments: total,
        monthlyPaymentInCents: 1_000,
        schedule: { chargeDay, today: boughtOn, cycle },
    });
}

function chargeDates(chargeDay: number, boughtOn: CivilDate, cycle: PurchaseCycle, count: number): string[] {
    const purchase = plan(chargeDay, boughtOn, cycle, 24);
    const dates: string[] = [];
    for (let index = 0; index < count; index += 1) {
        const { chargeDate } = purchase.chargeNext((previous) => nextCycleOpening(card(chargeDay, cycle), previous));
        assert.ok(chargeDate);
        dates.push(civilToIso(chargeDate));
    }
    return dates;
}

const ROWS: [number, PurchaseCycle, CivilDate, string[]][] = [
    [18, PurchaseCycle.NEXT, day(2026, 12, 17), ["2026-12-17", "2026-12-18", "2027-01-18", "2027-02-18"]],
    [18, PurchaseCycle.NEXT, day(2026, 12, 18), ["2026-12-18", "2027-01-18", "2027-02-18"]],
    [18, PurchaseCycle.CLOSING, day(2026, 12, 18), ["2026-12-18", "2026-12-19", "2027-01-19"]],
    [29, PurchaseCycle.NEXT, day(2027, 1, 29), ["2027-01-29", "2027-02-28", "2027-03-29"]],
    [30, PurchaseCycle.NEXT, day(2027, 1, 30), ["2027-01-30", "2027-02-28", "2027-03-30", "2027-04-30"]],
    [31, PurchaseCycle.NEXT, day(2027, 1, 31), ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]],
    [31, PurchaseCycle.CLOSING, day(2027, 2, 1), ["2027-02-01", "2027-03-01", "2027-04-01", "2027-05-01"]],
    [31, PurchaseCycle.NEXT, day(2028, 1, 31), ["2028-01-31", "2028-02-29", "2028-03-31"]],
];

for (const [cutOffDay, cycle, boughtOn, expected] of ROWS) {
    void test(`R1 R3 R18: corte ${String(cutOffDay)} ${cycle}, compra ${civilToIso(boughtOn)}: un cargo por apertura`, () => {
        assert.deepEqual(chargeDates(cutOffDay, boughtOn, cycle, expected.length), expected);
    });
}

void test("R18: durante dos anos hay exactamente una apertura por ciclo en cualquier corte y ciclo", () => {
    for (const cutOffDay of [1, 18, 28, 29, 30, 31]) {
        for (const cycle of [PurchaseCycle.NEXT, PurchaseCycle.CLOSING]) {
            const account = card(cutOffDay, cycle);
            const openings = new Set<string>();
            const cycles = new Set<string>();
            for (let step = 0; step < 730; step += 1) {
                const range = cycleContaining(account, addDays(day(2027, 1, 1), step));
                cycles.add(civilToIso(range.cutOffDate));
                openings.add(civilToIso(nextCycleOpening(account, range.start)));
            }
            assert.equal(openings.size, cycles.size, `${String(cutOffDay)} ${cycle}`);
        }
    }
});

void test("R17: sin dia de corte el primer cargo sigue un mes despues del alta", () => {
    const purchase = plan(11, day(2026, 12, 11), null);
    assert.deepEqual(purchase.nextChargeDate, day(2027, 1, 11));
});

void test("R4: la compra de una mensualidad se liquida con su unico cargo y ya no tiene fecha", () => {
    const purchase = plan(18, day(2026, 12, 18), PurchaseCycle.NEXT, 1);
    purchase.chargeNext((previous) => previous);
    assert.deepEqual([purchase.status, purchase.paidInstallments, purchase.nextChargeDate], ["SETTLED", 1, null]);
});
