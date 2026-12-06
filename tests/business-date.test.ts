import { test } from "node:test";
import assert from "node:assert/strict";
import { todayIn } from "../src/application/business-date.js";

void test("R2: 23:30 locales del 31 de enero sigue siendo 31 de enero", () => {
    assert.deepEqual(todayIn(new Date("2026-02-01T05:30:00Z")), { year: 2026, month: 1, day: 31 });
});

void test("R2: la medianoche local cambia el dia", () => {
    assert.deepEqual(todayIn(new Date("2026-02-01T05:59:59Z")), { year: 2026, month: 1, day: 31 });
    assert.deepEqual(todayIn(new Date("2026-02-01T06:00:00Z")), { year: 2026, month: 2, day: 1 });
});

void test("R2: cruce de anio en hora local", () => {
    assert.deepEqual(todayIn(new Date("2027-01-01T05:59:00Z")), { year: 2026, month: 12, day: 31 });
    assert.deepEqual(todayIn(new Date("2027-01-01T06:00:00Z")), { year: 2027, month: 1, day: 1 });
});

void test("R2: zona distinta a la de negocio", () => {
    assert.deepEqual(todayIn(new Date("2026-02-01T05:30:00Z"), "UTC"), { year: 2026, month: 2, day: 1 });
});

void test("R2: dias de cambio de horario conservan la fecha civil coherente con el runtime", () => {
    const april = todayIn(new Date("2026-04-05T12:00:00Z"));
    assert.deepEqual(april, { year: 2026, month: 4, day: 5 });
    const october = todayIn(new Date("2026-10-25T12:00:00Z"));
    assert.deepEqual(october, { year: 2026, month: 10, day: 25 });
});
