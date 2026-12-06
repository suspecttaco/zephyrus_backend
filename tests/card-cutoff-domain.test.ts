import { test } from "node:test";
import assert from "node:assert/strict";
import { cutOffInfo, nextCutOffDate, previousCutOffDate } from "../src/domain/card-cutoff.js";
import {
    addDays,
    civilToIso,
    daysBetween,
    daysInMonth,
    parseCivilIso,
    type CivilDate,
} from "../src/domain/civil-date.js";
import { DomainValidationError } from "../src/domain/errors.js";

function next(cutOffDay: number, today: string): string {
    const parsed = parseCivilIso(today);
    assert.ok(parsed);
    return civilToIso(nextCutOffDate(cutOffDay, parsed));
}

function info(cutOffDay: number, today: string) {
    const parsed = parseCivilIso(today);
    assert.ok(parsed);
    return cutOffInfo(cutOffDay, parsed);
}

void test("R1: dia 15 antes, en y despues del corte", () => {
    assert.equal(next(15, "2026-12-10"), "2026-12-15");
    assert.equal(next(15, "2026-12-15"), "2026-12-15");
    assert.equal(next(15, "2026-12-16"), "2027-01-15");
});

void test("R1: dia 31 se ajusta al ultimo dia del mes corto", () => {
    assert.equal(next(31, "2026-01-10"), "2026-01-31");
    assert.equal(next(31, "2026-02-10"), "2026-02-28");
    assert.equal(next(31, "2028-02-10"), "2028-02-29");
    assert.equal(next(31, "2026-04-10"), "2026-04-30");
    assert.equal(next(31, "2026-04-30"), "2026-04-30");
});

void test("R1: dias 29 y 30 en febrero", () => {
    assert.equal(next(30, "2026-02-01"), "2026-02-28");
    assert.equal(next(29, "2026-02-01"), "2026-02-28");
    assert.equal(next(29, "2028-02-01"), "2028-02-29");
    assert.equal(next(30, "2028-02-01"), "2028-02-29");
});

void test("R1: cruce de anio y corte de hoy", () => {
    assert.equal(next(5, "2026-12-20"), "2027-01-05");
    assert.equal(info(15, "2026-12-15").daysUntilCutOff, 0);
    assert.equal(next(31, "2026-02-28"), "2026-02-28");
    assert.equal(next(31, "2026-03-01"), "2026-03-31");
    assert.deepEqual(info(31, "2026-02-28"), { nextCutOffDate: "2026-02-28", daysUntilCutOff: 0 });
});

void test("R1: dia fuera de 1..31 o no entero lanza DomainValidationError", () => {
    const today: CivilDate = { year: 2026, month: 1, day: 1 };
    for (const bad of [0, 32, -1, 1.5, Number.NaN]) {
        assert.throws(() => nextCutOffDate(bad, today), DomainValidationError);
    }
});

void test("R1: propiedad sobre 8 anios y 31 dias", () => {
    for (let ordinal = 0; ordinal < 366 * 8; ordinal += 1) {
        const date = new Date(Date.UTC(2024, 0, 1 + ordinal));
        const today: CivilDate = {
            year: date.getUTCFullYear(),
            month: date.getUTCMonth() + 1,
            day: date.getUTCDate(),
        };
        for (let day = 1; day <= 31; day += 1) {
            const result = nextCutOffDate(day, today);
            const distance = daysBetween(today, result);
            assert.ok(distance >= 0 && distance < 32, `${civilToIso(today)} / ${String(day)}`);
            assert.equal(result.day, Math.min(day, daysInMonth(result.year, result.month)));
        }
    }
});

void test("parseCivilIso es estricto con el calendario", () => {
    assert.deepEqual(parseCivilIso("2028-02-29"), { year: 2028, month: 2, day: 29 });
    for (const bad of ["2026-02-29", "2026-13-01", "2026-1-01", "2026-04-31", "", "2026-01-01T00:00", "0000-01-01"]) {
        assert.equal(parseCivilIso(bad), null, bad);
    }
});

void test("N41: previousCutOffDate es el mayor corte estrictamente anterior a hoy", () => {
    const prev = (cutOffDay: number, today: string): string => {
        const parsed = parseCivilIso(today);
        assert.ok(parsed);
        return civilToIso(previousCutOffDate(cutOffDay, parsed));
    };
    assert.equal(prev(15, "2026-12-16"), "2026-12-15");
    assert.equal(prev(15, "2026-12-15"), "2026-11-15");
    assert.equal(prev(15, "2026-12-10"), "2026-11-15");
    assert.equal(prev(15, "2027-01-10"), "2026-12-15");
    assert.equal(prev(31, "2026-03-01"), "2026-02-28");
    assert.equal(prev(31, "2028-03-01"), "2028-02-29");
    assert.throws(() => prev(0, "2026-12-10"), DomainValidationError);
});

void test("N41: addDays suma dias civiles", () => {
    assert.deepEqual(addDays({ year: 2026, month: 1, day: 31 }, 28), { year: 2026, month: 2, day: 28 });
    assert.deepEqual(addDays({ year: 2026, month: 12, day: 15 }, 20), { year: 2027, month: 1, day: 4 });
});
