import { test } from "node:test";
import assert from "node:assert/strict";
import { monthOf, monthRange, startOfCivilDay } from "../src/application/month-range.js";

const NOW = new Date("2026-06-15T12:00:00Z");

function range(filter: Parameters<typeof monthRange>[0], now = NOW, timeZone = "America/Mexico_City") {
    const { from, to } = monthRange(filter, now, timeZone);
    return [from.toISOString(), to.toISOString()];
}

void test("N81 R5: el mes cambia en la medianoche de cada zona (23:59 y 00:00)", () => {
    const monthIn = (instant: string, zone: string) => monthOf(new Date(instant), zone);
    assert.deepEqual(monthIn("2026-12-01T05:59:00Z", "America/Mexico_City"), { year: 2026, month: 11 });
    assert.deepEqual(monthIn("2026-12-01T06:00:00Z", "America/Mexico_City"), { year: 2026, month: 12 });
    assert.deepEqual(monthIn("2026-12-01T06:59:00Z", "America/Phoenix"), { year: 2026, month: 11 });
    assert.deepEqual(monthIn("2026-12-01T07:00:00Z", "America/Phoenix"), { year: 2026, month: 12 });
});

void test("N81 R5: el rango del mes arranca a las 00:00 de la zona del usuario", () => {
    assert.deepEqual(range({ year: 2026, month: 12 }, NOW, "America/Phoenix"), [
        "2026-12-01T07:00:00.000Z",
        "2027-01-01T07:00:00.000Z",
    ]);
    assert.deepEqual(range({ year: 2026, month: 12 }, NOW, "America/Mazatlan"), [
        "2026-12-01T07:00:00.000Z",
        "2027-01-01T07:00:00.000Z",
    ]);
    assert.equal(
        startOfCivilDay({ year: 2026, month: 12, day: 15 }, "America/Phoenix").toISOString(),
        "2026-12-15T07:00:00.000Z",
    );
});

void test("N81 R5: sin mes explícito el año en curso sale de la zona (31 dic 23:30 UTC-7 aún es el año viejo)", () => {
    const instant = new Date("2027-01-01T06:30:00Z");
    assert.deepEqual(range({ month: 12 }, instant, "America/Phoenix"), [
        "2026-12-01T07:00:00.000Z",
        "2027-01-01T07:00:00.000Z",
    ]);
    assert.deepEqual(range({ month: 12 }, instant, "America/Mexico_City"), [
        "2027-12-01T06:00:00.000Z",
        "2028-01-01T06:00:00.000Z",
    ]);
});

void test("enero cubre desde las 00:00 locales y diciembre cierra en el primer instante del año siguiente", () => {
    assert.deepEqual(range({ year: 2026, month: 1 }), ["2026-01-01T06:00:00.000Z", "2026-02-01T06:00:00.000Z"]);
    assert.deepEqual(range({ year: 2026, month: 12 }), ["2026-12-01T06:00:00.000Z", "2027-01-01T06:00:00.000Z"]);
});

void test("febrero bisiesto dura 29 días y el no bisiesto 28", () => {
    const [leapFrom, leapTo] = range({ year: 2024, month: 2 });
    const [from, to] = range({ year: 2026, month: 2 });
    assert.equal((Date.parse(leapTo) - Date.parse(leapFrom)) / 86_400_000, 29);
    assert.equal((Date.parse(to) - Date.parse(from)) / 86_400_000, 28);
});

void test("un gasto del 31 de octubre a las 23:30 locales cae en octubre y no en noviembre", () => {
    const lateOctober = Date.parse("2026-11-01T05:30:00Z");
    const [octoberFrom, octoberTo] = range({ year: 2026, month: 10 });
    const [novemberFrom] = range({ year: 2026, month: 11 });
    assert.ok(lateOctober >= Date.parse(octoberFrom) && lateOctober < Date.parse(octoberTo));
    assert.ok(lateOctober < Date.parse(novemberFrom));
    assert.equal(octoberTo, novemberFrom);
});

void test("el límite superior es exclusivo: el primer instante de noviembre no pertenece a octubre", () => {
    const [, octoberTo] = range({ year: 2026, month: 10 });
    assert.equal(octoberTo, "2026-11-01T06:00:00.000Z");
});

void test("abril de 2022 cruza el inicio del horario de verano histórico y abril de 2026 no tiene horario de verano", () => {
    assert.deepEqual(range({ year: 2022, month: 4 }), ["2022-04-01T06:00:00.000Z", "2022-05-01T05:00:00.000Z"]);
    assert.deepEqual(range({ year: 2022, month: 5 }), ["2022-05-01T05:00:00.000Z", "2022-06-01T05:00:00.000Z"]);
    assert.deepEqual(range({ year: 2026, month: 4 }), ["2026-04-01T06:00:00.000Z", "2026-05-01T06:00:00.000Z"]);
});

void test("octubre de 2022 empieza en horario de verano y termina fuera de él", () => {
    assert.deepEqual(range({ year: 2022, month: 10 }), ["2022-10-01T05:00:00.000Z", "2022-11-01T06:00:00.000Z"]);
});

void test("un mes sin año usa el año en curso de la zona de negocio según el reloj", () => {
    assert.deepEqual(range({ month: 3 }, new Date("2025-02-10T12:00:00Z")), [
        "2025-03-01T06:00:00.000Z",
        "2025-04-01T06:00:00.000Z",
    ]);
    assert.deepEqual(range({ month: 3 }, new Date("2028-02-10T12:00:00Z")), [
        "2028-03-01T06:00:00.000Z",
        "2028-04-01T06:00:00.000Z",
    ]);
});

void test("el año en curso cambia a las 00:00 locales y no a medianoche UTC", () => {
    const beforeNewYear = new Date("2027-01-01T05:59:59Z");
    const atNewYear = new Date("2027-01-01T06:00:00Z");
    assert.equal(range({ month: 1 }, beforeNewYear)[0], "2026-01-01T06:00:00.000Z");
    assert.equal(range({ month: 1 }, atNewYear)[0], "2027-01-01T06:00:00.000Z");
});

void test("la zona es inyectable: en UTC los límites caen a medianoche UTC", () => {
    assert.deepEqual(range({ year: 2026, month: 10 }, NOW, "UTC"), [
        "2026-10-01T00:00:00.000Z",
        "2026-11-01T00:00:00.000Z",
    ]);
});

void test("un mes fuera de 1 a 12 o no entero lanza RangeError", () => {
    for (const month of [0, 13, -1, 1.5, Number.NaN]) {
        assert.throws(() => monthRange({ year: 2026, month }, NOW, "America/Mexico_City"), RangeError, String(month));
    }
});
