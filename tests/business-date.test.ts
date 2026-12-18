import { test } from "node:test";
import assert from "node:assert/strict";
import { todayIn } from "../src/application/business-date.js";

const MEXICO_CITY = "America/Mexico_City";
const PHOENIX = "America/Phoenix";
const MAZATLAN = "America/Mazatlan";

void test("R2: 23:30 locales del 31 de enero sigue siendo 31 de enero", () => {
    assert.deepEqual(todayIn(new Date("2026-02-01T05:30:00Z"), MEXICO_CITY), { year: 2026, month: 1, day: 31 });
});

void test("R2: la medianoche local cambia el dia", () => {
    assert.deepEqual(todayIn(new Date("2026-02-01T05:59:59Z"), MEXICO_CITY), { year: 2026, month: 1, day: 31 });
    assert.deepEqual(todayIn(new Date("2026-02-01T06:00:00Z"), MEXICO_CITY), { year: 2026, month: 2, day: 1 });
});

void test("R2: cruce de anio en hora local", () => {
    assert.deepEqual(todayIn(new Date("2027-01-01T05:59:00Z"), MEXICO_CITY), { year: 2026, month: 12, day: 31 });
    assert.deepEqual(todayIn(new Date("2027-01-01T06:00:00Z"), MEXICO_CITY), { year: 2027, month: 1, day: 1 });
});

void test("R2: zona distinta a la de Ciudad de Mexico", () => {
    assert.deepEqual(todayIn(new Date("2026-02-01T05:30:00Z"), "UTC"), { year: 2026, month: 2, day: 1 });
});

void test("R2: dias de cambio de horario conservan la fecha civil coherente con el runtime", () => {
    const april = todayIn(new Date("2026-04-05T12:00:00Z"), MEXICO_CITY);
    assert.deepEqual(april, { year: 2026, month: 4, day: 5 });
    const october = todayIn(new Date("2026-10-25T12:00:00Z"), MEXICO_CITY);
    assert.deepEqual(october, { year: 2026, month: 10, day: 25 });
});

void test("N81 R5: bordes de medianoche de dos zonas (23:59 y 00:00 de cada una)", () => {
    const cases: [string, string, { year: number; month: number; day: number }][] = [
        [MEXICO_CITY, "2026-12-15T05:59:00Z", { year: 2026, month: 12, day: 14 }],
        [MEXICO_CITY, "2026-12-15T06:00:00Z", { year: 2026, month: 12, day: 15 }],
        [PHOENIX, "2026-12-15T06:59:00Z", { year: 2026, month: 12, day: 14 }],
        [PHOENIX, "2026-12-15T07:00:00Z", { year: 2026, month: 12, day: 15 }],
        [MAZATLAN, "2026-12-15T06:59:00Z", { year: 2026, month: 12, day: 14 }],
        [MAZATLAN, "2026-12-15T07:00:00Z", { year: 2026, month: 12, day: 15 }],
    ];
    for (const [zone, instant, expected] of cases) {
        assert.deepEqual(todayIn(new Date(instant), zone), expected, `${zone} ${instant}`);
    }
});

void test("N81 R5: a las 23:30 de UTC-7 el dia civil sigue siendo el de la zona aunque en UTC-6 ya sea el siguiente", () => {
    const instant = new Date("2026-12-16T06:30:00Z");
    assert.deepEqual(todayIn(instant, MAZATLAN), { year: 2026, month: 12, day: 15 });
    assert.deepEqual(todayIn(instant, MEXICO_CITY), { year: 2026, month: 12, day: 16 });
});

void test("N81 R4: una zona con horario de verano cambia de offset y una sin él no", () => {
    const winter = new Date("2026-01-15T07:30:00Z");
    const summer = new Date("2026-07-15T07:30:00Z");
    assert.deepEqual(todayIn(winter, "America/Denver"), { year: 2026, month: 1, day: 15 });
    assert.deepEqual(todayIn(summer, "America/Denver"), { year: 2026, month: 7, day: 15 });
    assert.deepEqual(todayIn(new Date("2026-07-15T06:30:00Z"), "America/Denver"), { year: 2026, month: 7, day: 15 });
    assert.deepEqual(todayIn(new Date("2026-01-15T06:30:00Z"), "America/Denver"), { year: 2026, month: 1, day: 14 });
    assert.deepEqual(todayIn(new Date("2026-07-15T06:30:00Z"), PHOENIX), { year: 2026, month: 7, day: 14 });
});
