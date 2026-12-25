import { billedAtCutOff } from "./support/historic-movement.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cycleOfMovement, effectiveDateOf } from "../src/application/statement-cycle.js";
import { addDays, civilToIso, daysBetween, type CivilDate } from "../src/domain/civil-date.js";
import { Movement } from "../src/domain/entities/movement.js";
import { MovementType, PurchaseCycle } from "../src/domain/enums.js";
import {
    adjacentCycles,
    cycleOfInstallmentCharge,
    cycleRange,
    isCutOffDate,
    nextCycleOpening,
    type CycleAccount,
} from "../src/domain/statement-cycle.js";
import { statementCutOffFor } from "../src/domain/statement-cutoff.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const account = (cutOffDay: number, cycle: PurchaseCycle | null): CycleAccount => ({
    cutOffDay,
    cutOffDayPurchaseCycle: cycle,
    paymentDueDays: 20,
});

const day = (year: number, month: number, dayOfMonth: number): CivilDate => ({ year, month, day: dayOfMonth });
const iso = (date: CivilDate): string => civilToIso(date);

function movement(date: string, extra: { postedDate?: CivilDate; installmentPurchaseId?: string } = {}): Movement {
    return Movement.create({
        id: randomUUID(),
        accountId: randomUUID(),
        type: MovementType.EXPENSE,
        amountInCents: 100,
        description: "m",
        date: new Date(date),
        installmentPurchaseId: extra.installmentPurchaseId ?? null,
        installmentNumber: extra.installmentPurchaseId === undefined ? null : 1,
        postedDate: extra.postedDate ?? null,
    });
}

void test("R9 propiedad: un dia esta en cycleRange(C) si y solo si statementCutOffFor(dia) da C, para cada corte y ciclo", () => {
    const first = day(2027, 1, 1);
    const span = daysBetween(first, day(2028, 12, 31));
    for (const cycle of [PurchaseCycle.NEXT, PurchaseCycle.CLOSING, null]) {
        for (let cutOffDay = 1; cutOffDay <= 31; cutOffDay += 1) {
            const card = account(cutOffDay, cycle);
            for (let offset = 0; offset <= span; offset += 1) {
                const date = addDays(first, offset);
                const cutOff = statementCutOffFor(card, date)?.cutOffDate;
                assert.ok(cutOff, iso(date));
                const label = `${String(cycle)} ${String(cutOffDay)} ${iso(date)}`;
                assert.ok(isCutOffDate(card, cutOff), label);
                const own = cycleRange(card, cutOff);
                assert.ok(daysBetween(own.start, date) >= 0 && daysBetween(date, own.end) >= 0, label);
                const near = adjacentCycles(card, cutOff);
                for (const other of [near.previous, near.next]) {
                    const range = cycleRange(card, other);
                    const inside = daysBetween(range.start, date) >= 0 && daysBetween(date, range.end) >= 0;
                    assert.equal(inside, false, `${label} vecino ${iso(other)}`);
                }
            }
        }
    }
});

void test("R9: los ciclos contiguos no se solapan ni dejan huecos y cubren fin de ano", () => {
    for (const cycle of [PurchaseCycle.NEXT, PurchaseCycle.CLOSING]) {
        for (let cutOffDay = 1; cutOffDay <= 31; cutOffDay += 1) {
            const card = account(cutOffDay, cycle);
            const start = statementCutOffFor(card, day(2026, 6, 1))?.cutOffDate;
            assert.ok(start);
            let cutOff: CivilDate = start;
            for (let step = 0; step < 36; step += 1) {
                const range = cycleRange(card, cutOff);
                const next: CivilDate = adjacentCycles(card, cutOff).next;
                const following = cycleRange(card, next);
                assert.equal(iso(following.start), iso(addDays(range.end, 1)), `${String(cutOffDay)} ${iso(cutOff)}`);
                assert.equal(iso(adjacentCycles(card, next).previous), iso(cutOff));
                cutOff = next;
            }
        }
    }
});

void test("R9: forma de cycleRange con NEXT y CLOSING y corte 15", () => {
    const next = cycleRange(account(15, PurchaseCycle.NEXT), day(2026, 12, 15));
    assert.deepEqual(
        [iso(next.start), iso(next.end), iso(next.endExclusive), iso(next.cutOffDate)],
        ["2026-11-15", "2026-12-14", "2026-12-15", "2026-12-15"],
    );
    const closing = cycleRange(account(15, PurchaseCycle.CLOSING), day(2026, 12, 15));
    assert.deepEqual(
        [iso(closing.start), iso(closing.end), iso(closing.endExclusive)],
        ["2026-11-16", "2026-12-15", "2026-12-16"],
    );
    const yearEnd = cycleRange(account(15, null), day(2027, 1, 15));
    assert.deepEqual([iso(yearEnd.start), iso(yearEnd.end)], ["2026-12-15", "2027-01-14"]);
});

void test("R9: el corte 31 cae el ultimo dia de febrero, tambien en bisiesto", () => {
    const card = account(31, PurchaseCycle.NEXT);
    const common = cycleRange(card, day(2027, 2, 28));
    assert.deepEqual([iso(common.start), iso(common.end)], ["2027-01-31", "2027-02-27"]);
    const leap = cycleRange(card, day(2028, 2, 29));
    assert.deepEqual([iso(leap.start), iso(leap.end)], ["2028-01-31", "2028-02-28"]);
    assert.equal(iso(adjacentCycles(card, day(2028, 2, 29)).next), "2028-03-31");
    assert.equal(iso(adjacentCycles(card, day(2027, 3, 31)).previous), "2027-02-28");
    assert.equal(isCutOffDate(card, day(2027, 2, 28)), true);
    assert.equal(isCutOffDate(card, day(2027, 2, 27)), false);
    assert.equal(isCutOffDate(card, day(2027, 3, 30)), false);
});

void test("R9 caso real de N62: pago el 12 con asiento el 16 y corte 15 cuenta al ciclo del 15 de enero", () => {
    const card = account(15, PurchaseCycle.NEXT);
    const paid = movement("2026-12-12T18:00:00.000Z", { postedDate: day(2026, 12, 16) });
    assert.equal(iso(cycleOfMovement(card, paid, DEFAULT_TIME_ZONE)), "2027-01-15");
    assert.equal(iso(effectiveDateOf(paid, DEFAULT_TIME_ZONE)), "2026-12-16");
    const immediate = movement("2026-12-12T18:00:00.000Z");
    assert.equal(iso(cycleOfMovement(card, immediate, DEFAULT_TIME_ZONE)), "2026-12-15");
});

void test("R2 R10: en dia de corte con NEXT la mensualidad nueva cuenta al ciclo que abre y la historica al que cierra", () => {
    const card = account(15, PurchaseCycle.NEXT);
    const chargeDay = "2026-12-15T06:00:00.000Z";
    const installment = movement(chargeDay, { installmentPurchaseId: randomUUID() });
    assert.equal(iso(cycleOfMovement(card, installment, DEFAULT_TIME_ZONE)), "2027-01-15");
    const historic = billedAtCutOff(installment);
    assert.equal(iso(cycleOfMovement(card, historic, DEFAULT_TIME_ZONE)), "2026-12-15");
    assert.equal(iso(cycleOfMovement(card, movement(chargeDay), DEFAULT_TIME_ZONE)), "2027-01-15");
    assert.equal(iso(cycleOfInstallmentCharge(card, day(2026, 12, 15))), "2026-12-15");
    assert.equal(iso(cycleOfInstallmentCharge(card, day(2026, 12, 16))), "2027-01-15");
});

void test("R9: cycleOfMovement usa el dia civil de la zona de negocio, no el de UTC, cerca de medianoche", () => {
    const card = account(15, PurchaseCycle.CLOSING);
    const lateNight = movement("2026-12-16T05:30:00.000Z");
    assert.equal(iso(effectiveDateOf(lateNight, DEFAULT_TIME_ZONE)), "2026-12-15");
    assert.equal(iso(cycleOfMovement(card, lateNight, DEFAULT_TIME_ZONE)), "2026-12-15");
    const morning = movement("2026-12-16T06:30:00.000Z");
    assert.equal(iso(cycleOfMovement(card, morning, DEFAULT_TIME_ZONE)), "2027-01-15");
});

void test("R1 R18: la apertura siguiente es el dia del corte con NEXT y el posterior con CLOSING", () => {
    const account = (cutOffDayPurchaseCycle: PurchaseCycle) => ({
        cutOffDay: 18,
        cutOffDayPurchaseCycle,
        paymentDueDays: null,
    });
    const day = (date: number) => ({ year: 2026, month: 12, day: date });
    assert.deepEqual(nextCycleOpening(account(PurchaseCycle.NEXT), day(17)), day(18));
    assert.deepEqual(nextCycleOpening(account(PurchaseCycle.CLOSING), day(18)), day(19));
    assert.deepEqual(nextCycleOpening(account(PurchaseCycle.NEXT), day(18)), { year: 2027, month: 1, day: 18 });
});
