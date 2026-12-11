import { test } from "node:test";
import assert from "node:assert/strict";
import { civilToIso, parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { RecurringFrequency } from "../src/domain/enums.js";
import {
    isOccurrence,
    nextOccurrenceOnOrAfter,
    occurrencesBetween,
    type RecurringSchedule,
} from "../src/domain/recurring-schedule.js";

const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};
const iso = (dates: CivilDate[]): string[] => dates.map(civilToIso);

const schedule = (
    frequency: RecurringFrequency,
    payDay: number,
    startDate: string,
    payMonth: number | null = null,
): RecurringSchedule => ({ frequency, payDay, payMonth, startDate: d(startDate) });

void test("R5: semanal cae en el dia ISO pedido y cruza mes y ano", () => {
    const mondays = schedule(RecurringFrequency.WEEKLY, 1, "2026-01-01");
    assert.deepEqual(iso(occurrencesBetween(mondays, d("2026-12-20"), d("2027-01-12"))), [
        "2026-12-21",
        "2026-12-28",
        "2027-01-04",
        "2027-01-11",
    ]);
    const sundays = schedule(RecurringFrequency.WEEKLY, 7, "2026-01-01");
    assert.deepEqual(iso(occurrencesBetween(sundays, d("2026-12-27"), d("2027-01-04"))), ["2026-12-27", "2027-01-03"]);
});

void test("R5: mensual con dia 31 se ajusta al ultimo dia en meses de 28, 29, 30 y 31", () => {
    const monthly = schedule(RecurringFrequency.MONTHLY, 31, "2027-01-01");
    assert.deepEqual(iso(occurrencesBetween(monthly, d("2027-01-01"), d("2027-06-01"))), [
        "2027-01-31",
        "2027-02-28",
        "2027-03-31",
        "2027-04-30",
        "2027-05-31",
    ]);
    const leap = schedule(RecurringFrequency.MONTHLY, 31, "2028-01-01");
    assert.deepEqual(iso(occurrencesBetween(leap, d("2028-02-01"), d("2028-03-01"))), ["2028-02-29"]);
});

void test("R5: mensual cruza de diciembre a enero", () => {
    const monthly = schedule(RecurringFrequency.MONTHLY, 15, "2026-01-01");
    assert.deepEqual(iso(occurrencesBetween(monthly, d("2026-12-01"), d("2027-02-01"))), ["2026-12-15", "2027-01-15"]);
});

void test("R5: anual del 29 de febrero cae el 29 en bisiesto y el 28 en ano comun", () => {
    const yearly = schedule(RecurringFrequency.YEARLY, 29, "2026-01-01", 2);
    assert.deepEqual(iso(occurrencesBetween(yearly, d("2027-01-01"), d("2029-01-01"))), ["2027-02-28", "2028-02-29"]);
});

void test("R5: startDate a mitad del periodo descarta ocurrencias anteriores", () => {
    const monthly = schedule(RecurringFrequency.MONTHLY, 10, "2026-12-11");
    assert.deepEqual(iso(occurrencesBetween(monthly, d("2026-11-01"), d("2027-02-01"))), ["2027-01-10"]);
    assert.equal(civilToIso(nextOccurrenceOnOrAfter(monthly, d("2026-01-01"))), "2027-01-10");
    const weekly = schedule(RecurringFrequency.WEEKLY, 3, "2026-12-10");
    assert.equal(civilToIso(nextOccurrenceOnOrAfter(weekly, d("2026-12-01"))), "2026-12-16");
});

void test("R5: rango vacio y from igual a to no producen ocurrencias; el limite superior es exclusivo", () => {
    const monthly = schedule(RecurringFrequency.MONTHLY, 15, "2026-01-01");
    assert.deepEqual(occurrencesBetween(monthly, d("2026-12-15"), d("2026-12-15")), []);
    assert.deepEqual(occurrencesBetween(monthly, d("2026-12-16"), d("2027-01-15")), []);
    assert.deepEqual(iso(occurrencesBetween(monthly, d("2026-12-15"), d("2026-12-16"))), ["2026-12-15"]);
});

void test("R5: las ocurrencias salen ordenadas y sin duplicados", () => {
    const weekly = schedule(RecurringFrequency.WEEKLY, 5, "2026-01-01");
    const found = iso(occurrencesBetween(weekly, d("2026-01-01"), d("2027-01-01")));
    assert.equal(found.length, 52);
    assert.deepEqual(found, [...new Set(found)].sort());
});

void test("R5: nextOccurrenceOnOrAfter incluye el mismo dia e isOccurrence lo confirma", () => {
    const monthly = schedule(RecurringFrequency.MONTHLY, 15, "2026-01-01");
    assert.equal(civilToIso(nextOccurrenceOnOrAfter(monthly, d("2026-12-15"))), "2026-12-15");
    assert.equal(civilToIso(nextOccurrenceOnOrAfter(monthly, d("2026-12-16"))), "2027-01-15");
    assert.equal(isOccurrence(monthly, d("2026-12-15")), true);
    assert.equal(isOccurrence(monthly, d("2026-12-16")), false);
    assert.equal(isOccurrence(monthly, d("2025-12-15")), false);
});

void test("R5: un rango mayor al tope defensivo se rechaza", () => {
    const monthly = schedule(RecurringFrequency.MONTHLY, 15, "2026-01-01");
    assert.throws(() => occurrencesBetween(monthly, d("2026-01-01"), d("2040-01-01")));
});
