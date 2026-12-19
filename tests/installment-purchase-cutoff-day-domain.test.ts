import { test } from "node:test";
import assert from "node:assert/strict";
import { nextCutOffDate } from "../src/domain/card-cutoff.js";
import { addDays, civilToIso, daysBetween, type CivilDate } from "../src/domain/civil-date.js";
import { InstallmentPurchase, type CycleChargeConflict } from "../src/domain/entities/installment-purchase.js";
import { PurchaseCycle } from "../src/domain/enums.js";

const day = (year: number, month: number, date: number): CivilDate => ({ year, month, day: date });

function plan(
    chargeDay: number,
    boughtOn: CivilDate,
    cycle: PurchaseCycle = PurchaseCycle.NEXT,
    totalInstallments = 6,
): InstallmentPurchase {
    return InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: crypto.randomUUID(),
        description: "Laptop",
        totalAmountInCents: totalInstallments * 1_000,
        totalInstallments,
        monthlyPaymentInCents: 1_000,
        schedule: { chargeDay, today: boughtOn, cycle },
    });
}

const paid = (purchase: InstallmentPurchase, chargeDay: number, count: number): InstallmentPurchase => {
    for (let index = 0; index < count; index += 1) purchase.chargeNext(chargeDay);
    return purchase;
};

const next = (purchase: InstallmentPurchase): string | null =>
    purchase.nextChargeDate === null ? null : civilToIso(purchase.nextChargeDate);

interface Row {
    row: number;
    name: string;
    chargeDay: number;
    boughtOn: CivilDate;
    cycle?: PurchaseCycle;
    installments?: number;
    charged?: number;
    first?: string;
    today: CivilDate;
    expected: CycleChargeConflict | null;
    afterPay?: string | null;
}

const ROWS: Row[] = [
    {
        row: 1,
        name: "corte 18 NEXT, compra 18 dic, hoy 18 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: null,
        afterPay: "2027-02-18",
    },
    {
        row: 2,
        name: "idem tras pagar, el mismo dia",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        charged: 1,
        first: "2027-02-18",
        today: day(2026, 12, 18),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 3,
        name: "idem tras pagar, el 19 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        charged: 1,
        first: "2027-02-18",
        today: day(2026, 12, 19),
        expected: "CYCLE_CHARGED",
    },
    {
        row: 4,
        name: "sin pagar el 18 ene (corte siguiente)",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        first: "2027-01-18",
        today: day(2027, 1, 18),
        expected: null,
    },
    {
        row: 5,
        name: "sin pagar el 31 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        first: "2027-01-18",
        today: day(2026, 12, 31),
        expected: null,
    },
    {
        row: 5,
        name: "sin pagar el 17 ene",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        first: "2027-01-18",
        today: day(2027, 1, 17),
        expected: null,
    },
    {
        row: 6,
        name: "compra del 17 dic, hoy 18 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 17),
        first: "2026-12-18",
        today: day(2026, 12, 18),
        expected: null,
        afterPay: "2027-01-18",
    },
    {
        row: 7,
        name: "compra del 17 dic, segundo clic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 17),
        charged: 1,
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 8,
        name: "compra del 17 dic pagada, el 19 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 17),
        charged: 1,
        first: "2027-01-18",
        today: day(2026, 12, 19),
        expected: null,
    },
    {
        row: 9,
        name: "compra del 17 dic con el barrido ya cargado hoy",
        chargeDay: 18,
        boughtOn: day(2026, 12, 17),
        charged: 1,
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 10,
        name: "CLOSING compra 18 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        cycle: PurchaseCycle.CLOSING,
        first: "2026-12-18",
        today: day(2026, 12, 18),
        expected: null,
        afterPay: "2027-01-18",
    },
    {
        row: 10,
        name: "CLOSING compra 18 dic, segundo clic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        cycle: PurchaseCycle.CLOSING,
        charged: 1,
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 11,
        name: "corte 13 NEXT compra 18 dic",
        chargeDay: 13,
        boughtOn: day(2026, 12, 18),
        first: "2027-01-13",
        today: day(2026, 12, 18),
        expected: null,
    },
    {
        row: 12,
        name: "corte 31 NEXT compra 31 ene 2027",
        chargeDay: 31,
        boughtOn: day(2027, 1, 31),
        first: "2027-02-28",
        today: day(2027, 1, 31),
        expected: null,
        afterPay: "2027-03-31",
    },
    {
        row: 13,
        name: "corte 31 NEXT compra 28 feb 2027",
        chargeDay: 31,
        boughtOn: day(2027, 2, 28),
        first: "2027-03-31",
        today: day(2027, 2, 28),
        expected: null,
        afterPay: "2027-04-30",
    },
    {
        row: 13,
        name: "corte 31, 28 feb 2027 tras pagar",
        chargeDay: 31,
        boughtOn: day(2027, 2, 28),
        charged: 1,
        first: "2027-04-30",
        today: day(2027, 2, 28),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 14,
        name: "corte 31 NEXT compra 29 feb 2028 (bisiesto)",
        chargeDay: 31,
        boughtOn: day(2028, 2, 29),
        first: "2028-03-31",
        today: day(2028, 2, 29),
        expected: null,
    },
    {
        row: 15,
        name: "corte 30 NEXT compra 28 feb 2027",
        chargeDay: 30,
        boughtOn: day(2027, 2, 28),
        first: "2027-03-30",
        today: day(2027, 2, 28),
        expected: null,
    },
    {
        row: 16,
        name: "corte 31 NEXT compra 31 dic 2026",
        chargeDay: 31,
        boughtOn: day(2026, 12, 31),
        first: "2027-01-31",
        today: day(2026, 12, 31),
        expected: null,
        afterPay: "2027-02-28",
    },
    {
        row: 17,
        name: "una mensualidad, NEXT compra 18 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        installments: 1,
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: null,
        afterPay: null,
    },
    {
        row: 18,
        name: "dos mensualidades, pagar el 18 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        installments: 2,
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: null,
        afterPay: "2027-02-18",
    },
    {
        row: 18,
        name: "dos mensualidades, 1 pagada, 19 dic",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        installments: 2,
        charged: 1,
        first: "2027-02-18",
        today: day(2026, 12, 19),
        expected: "CYCLE_CHARGED",
    },
    {
        row: 18,
        name: "dos mensualidades, 1 pagada, 17 ene",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        installments: 2,
        charged: 1,
        first: "2027-02-18",
        today: day(2027, 1, 17),
        expected: "CYCLE_CHARGED",
    },
    {
        row: 18,
        name: "dos mensualidades, 1 pagada, 18 ene",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        installments: 2,
        charged: 1,
        first: "2027-02-18",
        today: day(2027, 1, 18),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 18,
        name: "dos mensualidades, 1 pagada, 19 ene",
        chargeDay: 18,
        boughtOn: day(2026, 12, 18),
        installments: 2,
        charged: 1,
        first: "2027-02-18",
        today: day(2027, 1, 19),
        expected: null,
    },
    {
        row: 19,
        name: "compra 18 nov NEXT, barrido cargo la 1 el 18 dic",
        chargeDay: 18,
        boughtOn: day(2026, 11, 18),
        installments: 2,
        charged: 1,
        first: "2027-01-18",
        today: day(2026, 12, 18),
        expected: "CHARGED_FOR_CLOSING_CYCLE",
    },
    {
        row: 19,
        name: "idem, el 19 dic",
        chargeDay: 18,
        boughtOn: day(2026, 11, 18),
        installments: 2,
        charged: 1,
        first: "2027-01-18",
        today: day(2026, 12, 19),
        expected: null,
    },
];

for (const entry of ROWS) {
    void test(`R1 R2 R3 R5 R9 fila ${String(entry.row)}: ${entry.name} -> ${entry.expected ?? "pagable"}`, () => {
        const purchase = plan(entry.chargeDay, entry.boughtOn, entry.cycle, entry.installments);
        if (entry.charged) paid(purchase, entry.chargeDay, entry.charged);
        assert.equal(next(purchase), entry.first ?? next(purchase));
        assert.equal(purchase.cycleChargeConflict(entry.chargeDay, entry.today), entry.expected);
        assert.equal(purchase.isCycleCharged(entry.chargeDay, entry.today), entry.expected !== null);
        if (entry.afterPay !== undefined && entry.expected === null) {
            purchase.chargeNext(entry.chargeDay);
            assert.equal(next(purchase), entry.afterPay);
            if (entry.afterPay !== null) {
                assert.equal(
                    purchase.cycleChargeConflict(entry.chargeDay, entry.today),
                    daysBetween(entry.today, nextCutOffDate(entry.chargeDay, entry.today)) === 0
                        ? "CHARGED_FOR_CLOSING_CYCLE"
                        : "CYCLE_CHARGED",
                );
            }
        }
    });
}

void test("R1 R9 fila 17: la compra de una mensualidad se liquida al pagar y ya no tiene fecha", () => {
    const purchase = plan(18, day(2026, 12, 18), PurchaseCycle.NEXT, 1);
    purchase.chargeNext(18);
    assert.equal(purchase.status, "SETTLED");
    assert.equal(purchase.nextChargeDate, null);
    assert.equal(purchase.cycleChargeConflict(18, day(2026, 12, 18)), null);
});

void test("R5 fila 20: sin calendario (previa a N42) no hay conflicto de ciclo", () => {
    const legacy = InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: crypto.randomUUID(),
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    assert.equal(legacy.nextChargeDate, null);
    assert.equal(legacy.cycleChargeConflict(18, day(2026, 12, 18)), null);
    assert.equal(legacy.isCycleCharged(18, day(2026, 12, 18)), false);
});

void test("R5 fila 21: corte cambiado de 18 a 25 con fecha 18 ene guardada: 409 el 18 dic y pagable el 25 dic", () => {
    const purchase = plan(18, day(2026, 12, 18));
    assert.equal(next(purchase), "2027-01-18");
    assert.equal(purchase.cycleChargeConflict(25, day(2026, 12, 18)), "CYCLE_CHARGED");
    assert.equal(purchase.cycleChargeConflict(25, day(2026, 12, 25)), null);
});

void test("R5 (a, b): con paidInstallments > 0 el dia del corte nunca es pagable, con cualquier corte y ciclo", () => {
    for (const chargeDay of [1, 13, 18, 25, 28, 30, 31]) {
        for (const cycle of [PurchaseCycle.NEXT, PurchaseCycle.CLOSING]) {
            const purchase = plan(chargeDay, day(2026, 12, 1), cycle, 24);
            let today = day(2026, 12, 1);
            for (let step = 0; step < 500; step += 1) {
                const cutOffDay = daysBetween(today, nextCutOffDate(chargeDay, today)) === 0;
                const conflict = purchase.cycleChargeConflict(chargeDay, today);
                if (cutOffDay && purchase.paidInstallments > 0 && purchase.isActive) {
                    assert.notEqual(conflict, null, `${String(chargeDay)} ${cycle} ${civilToIso(today)}`);
                }
                if (conflict === null && purchase.isActive) purchase.chargeNext(chargeDay);
                today = addDays(today, 1);
            }
        }
    }
});

void test("R3 R4: una cadena de pagos diarios nunca carga dos mensualidades el mismo dia civil ni mas de una por ciclo", () => {
    for (const chargeDay of [1, 13, 18, 25, 30, 31]) {
        for (const cycle of [PurchaseCycle.NEXT, PurchaseCycle.CLOSING]) {
            for (const boughtOn of [day(2026, 12, 17), day(2026, 12, 18), day(2027, 2, 28)]) {
                const purchase = plan(chargeDay, boughtOn, cycle, 24);
                const chargedOn = new Map<string, number>();
                let today = boughtOn;
                for (let step = 0; step < 700; step += 1) {
                    if (purchase.isActive && purchase.cycleChargeConflict(chargeDay, today) === null) {
                        purchase.chargeNext(chargeDay);
                        const key = civilToIso(today);
                        chargedOn.set(key, (chargedOn.get(key) ?? 0) + 1);
                    }
                    today = addDays(today, 1);
                }
                assert.ok([...chargedOn.values()].every((count) => count === 1));
                const closings = new Set(
                    [...chargedOn.keys()].map((key) => {
                        const [year, month, date] = key.split("-").map(Number);
                        return civilToIso(nextCutOffDate(chargeDay, day(year, month, date)));
                    }),
                );
                assert.equal(closings.size, chargedOn.size, `${String(chargeDay)} ${cycle} ${civilToIso(boughtOn)}`);
            }
        }
    }
});

void test("R5 (d): pagar por adelantado no desplaza el calendario ni cambia las fechas programadas", () => {
    const early = plan(18, day(2026, 12, 18));
    const scheduled = plan(18, day(2026, 12, 18));
    early.chargeNext(18);
    scheduled.chargeNext(18);
    assert.equal(next(early), next(scheduled));
    assert.equal(next(early), "2027-02-18");
});
