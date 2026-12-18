import { test } from "node:test";
import assert from "node:assert/strict";
import { monthOf } from "../src/application/month-range.js";
import { calendarMonths, resolveAnalyticsPeriod } from "../src/application/report-period.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

function iso(period: { from: Date; to: Date }): string[] {
    return [period.from.toISOString(), period.to.toISOString()];
}

void test("R2: sin filtros la ventana son los ultimos 6 meses incluido el actual", () => {
    assert.deepEqual(iso(resolveAnalyticsPeriod({}, new Date("2026-11-24T12:00:00Z"), DEFAULT_TIME_ZONE)), [
        "2026-06-01T06:00:00.000Z",
        "2026-12-01T06:00:00.000Z",
    ]);
});

void test("R2: la ventana por defecto cruza el cambio de anio y usa el mes de Ciudad de Mexico", () => {
    assert.deepEqual(iso(resolveAnalyticsPeriod({}, new Date("2026-02-10T12:00:00Z"), DEFAULT_TIME_ZONE)), [
        "2025-09-01T06:00:00.000Z",
        "2026-03-01T06:00:00.000Z",
    ]);
    // 1 ene 03:00Z todavia es 31 dic en Ciudad de Mexico
    assert.deepEqual(iso(resolveAnalyticsPeriod({}, new Date("2026-01-01T03:00:00Z"), DEFAULT_TIME_ZONE)), [
        "2025-07-01T06:00:00.000Z",
        "2026-01-01T06:00:00.000Z",
    ]);
});

void test("R2: la ventana por defecto respeta el cambio de horario historico", () => {
    // en 2022 el horario de verano terminaba el 30 oct: oct empieza a las 05:00Z y nov a las 06:00Z
    assert.deepEqual(iso(resolveAnalyticsPeriod({}, new Date("2022-11-15T12:00:00Z"), DEFAULT_TIME_ZONE)), [
        "2022-06-01T05:00:00.000Z",
        "2022-12-01T06:00:00.000Z",
    ]);
    const months = calendarMonths(
        {
            from: new Date("2022-10-15T00:00:00Z"),
            to: new Date("2022-11-15T00:00:00Z"),
        },
        DEFAULT_TIME_ZONE,
    );
    assert.deepEqual(
        months.map((m) => [m.month, m.from.toISOString(), m.to.toISOString()]),
        [
            ["2022-10", "2022-10-01T05:00:00.000Z", "2022-11-01T06:00:00.000Z"],
            ["2022-11", "2022-11-01T06:00:00.000Z", "2022-12-01T06:00:00.000Z"],
        ],
    );
});

void test("R2: mes con y sin anio y rango conservan el comportamiento de los demas reportes", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    assert.deepEqual(iso(resolveAnalyticsPeriod({ month: { month: 3 } }, now, DEFAULT_TIME_ZONE)), [
        "2026-03-01T06:00:00.000Z",
        "2026-04-01T06:00:00.000Z",
    ]);
    assert.deepEqual(iso(resolveAnalyticsPeriod({ month: { year: 2025, month: 12 } }, now, DEFAULT_TIME_ZONE)), [
        "2025-12-01T06:00:00.000Z",
        "2026-01-01T06:00:00.000Z",
    ]);
    const from = new Date("2026-01-10T00:00:00Z");
    const to = new Date("2026-02-10T00:00:00Z");
    assert.deepEqual(iso(resolveAnalyticsPeriod({ from, to }, now, DEFAULT_TIME_ZONE)), [
        from.toISOString(),
        to.toISOString(),
    ]);
});

void test("R2: calendarMonths cubre cruce de anio, largo de 28/29/30/31 dias y febrero bisiesto", () => {
    const months = calendarMonths(
        {
            from: new Date("2023-12-31T00:00:00Z"),
            to: new Date("2024-04-02T00:00:00Z"),
        },
        DEFAULT_TIME_ZONE,
    );
    assert.deepEqual(
        months.map((m) => m.month),
        ["2023-12", "2024-01", "2024-02", "2024-03", "2024-04"],
    );
    const days = months.map((m) => (m.to.getTime() - m.from.getTime()) / 86_400_000);
    assert.deepEqual(days, [31, 31, 29, 31, 30]);
    const feb2025 = calendarMonths(
        { from: new Date("2025-02-05T12:00:00Z"), to: new Date("2025-02-06T12:00:00Z") },
        DEFAULT_TIME_ZONE,
    );
    assert.deepEqual(
        feb2025.map((m) => (m.to.getTime() - m.from.getTime()) / 86_400_000),
        [28],
    );
});

void test("R2: los meses son contiguos y el ultimo es el que contiene to menos 1 ms", () => {
    const months = calendarMonths(
        { from: new Date("2026-01-15T00:00:00Z"), to: new Date("2026-04-01T06:00:00Z") },
        DEFAULT_TIME_ZONE,
    );
    assert.deepEqual(
        months.map((m) => m.month),
        ["2026-01", "2026-02", "2026-03"],
    );
    for (let i = 1; i < months.length; i++) assert.equal(months[i].from.getTime(), months[i - 1].to.getTime());
    const next = calendarMonths(
        { from: new Date("2026-01-15T00:00:00Z"), to: new Date("2026-04-01T06:00:00.001Z") },
        DEFAULT_TIME_ZONE,
    );
    assert.equal(next.at(-1)?.month, "2026-04");
});

void test("R2: un rango de 366 dias alineado a meses toca 13 y uno desfasado puede tocar 14", () => {
    const aligned = calendarMonths(
        {
            from: new Date("2026-01-01T06:00:00Z"),
            to: new Date("2027-01-02T06:00:00Z"),
        },
        DEFAULT_TIME_ZONE,
    );
    assert.equal(aligned.length, 13);
    assert.equal(aligned[0].month, "2026-01");
    assert.equal(aligned[12].month, "2027-01");
    // un rango de 366 dias que empieza el 31 de enero roza un decimocuarto mes: no es un tope de 13
    const shifted = calendarMonths(
        {
            from: new Date("2026-01-31T12:00:00Z"),
            to: new Date("2027-02-01T12:00:00Z"),
        },
        DEFAULT_TIME_ZONE,
    );
    assert.equal(shifted.length, 14);
});

void test("R2: monthOf usa la zona de negocio y no la del servidor", () => {
    assert.deepEqual(monthOf(new Date("2026-01-01T03:00:00Z"), DEFAULT_TIME_ZONE), { year: 2025, month: 12 });
    assert.deepEqual(monthOf(new Date("2026-01-01T06:00:00Z"), DEFAULT_TIME_ZONE), { year: 2026, month: 1 });
});
