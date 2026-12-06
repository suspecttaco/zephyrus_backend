import { test } from "node:test";
import assert from "node:assert/strict";
import { BUSINESS_TIME_ZONE, monthRange } from "../src/application/month-range.js";

const NOW = new Date("2026-06-15T12:00:00Z");

function range(filter: Parameters<typeof monthRange>[0], now = NOW, timeZone?: string) {
    const { from, to } = monthRange(filter, now, timeZone);
    return [from.toISOString(), to.toISOString()];
}

void test("la zona de negocio es America/Mexico_City", () => {
    assert.equal(BUSINESS_TIME_ZONE, "America/Mexico_City");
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
        assert.throws(() => monthRange({ year: 2026, month }, NOW), RangeError, String(month));
    }
});
