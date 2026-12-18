import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveReportPeriod } from "../src/application/report-period.js";
import { parseSearchQuery } from "../src/presentation/request-validation.js";
import { RequestValidationError } from "../src/presentation/http.js";
import { reportQuerySchema } from "../src/presentation/schemas/report-schemas.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const GROUP = "11111111-1111-4111-8111-111111111111";

function iso(period: { from: Date; to: Date }): string[] {
    return [period.from.toISOString(), period.to.toISOString()];
}

function rejection(query: unknown): { field: string; message: string }[] {
    try {
        parseSearchQuery(reportQuerySchema, query);
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        assert.equal(error.asBadRequest, true);
        return error.details;
    }
    assert.fail("la consulta debia rechazarse");
}

void test("R3: sin mes ni rango el periodo es el mes en curso de America/Mexico_City", () => {
    assert.deepEqual(iso(resolveReportPeriod({}, new Date("2026-11-24T12:00:00Z"), DEFAULT_TIME_ZONE)), [
        "2026-11-01T06:00:00.000Z",
        "2026-12-01T06:00:00.000Z",
    ]);
    // 1 ene 03:00Z todavia es 31 dic en Ciudad de Mexico
    assert.deepEqual(iso(resolveReportPeriod({}, new Date("2026-01-01T03:00:00Z"), DEFAULT_TIME_ZONE)), [
        "2025-12-01T06:00:00.000Z",
        "2026-01-01T06:00:00.000Z",
    ]);
});

void test("R3: mes con y sin anio, y rango explicito", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    assert.deepEqual(iso(resolveReportPeriod({ month: { month: 3 } }, now, DEFAULT_TIME_ZONE)), [
        "2026-03-01T06:00:00.000Z",
        "2026-04-01T06:00:00.000Z",
    ]);
    assert.deepEqual(iso(resolveReportPeriod({ month: { year: 2025, month: 12 } }, now, DEFAULT_TIME_ZONE)), [
        "2025-12-01T06:00:00.000Z",
        "2026-01-01T06:00:00.000Z",
    ]);
    const from = new Date("2026-01-10T00:00:00Z");
    const to = new Date("2026-02-10T00:00:00Z");
    assert.deepEqual(iso(resolveReportPeriod({ from, to }, now, DEFAULT_TIME_ZONE)), [
        from.toISOString(),
        to.toISOString(),
    ]);
});

void test("R3: la consulta valida normaliza grupo y acepta mes o la pareja from/to", () => {
    const parsed = parseSearchQuery(reportQuerySchema, { grupo: GROUP.toUpperCase(), mes: "2026-03" });
    assert.equal(parsed.grupo, GROUP);
    assert.deepEqual(parsed.mes, { year: 2026, month: 3 });
    assert.ok(
        parseSearchQuery(reportQuerySchema, { grupo: GROUP, from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" }),
    );
    assert.ok(parseSearchQuery(reportQuerySchema, { grupo: GROUP }));
});

void test("R3: 366 dias es valido y 367 es invalido", () => {
    const from = "2026-01-01T00:00:00Z";
    assert.ok(parseSearchQuery(reportQuerySchema, { grupo: GROUP, from, to: "2027-01-02T00:00:00Z" }));
    const details = rejection({ grupo: GROUP, from, to: "2027-01-03T00:00:00Z" });
    assert.deepEqual(details, [{ field: "to", message: "The range cannot exceed 366 days." }]);
});

void test("R3: mes con from o to, solo uno de from/to, from >= to, claves desconocidas y grupo no UUID responden con details", () => {
    assert.deepEqual(rejection({ grupo: GROUP, mes: "3", from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" }), [
        { field: "mes", message: "Cannot be combined with from or to." },
    ]);
    assert.deepEqual(rejection({ grupo: GROUP, from: "2026-01-01T00:00:00Z" }), [
        { field: "from", message: "from and to must be provided together." },
    ]);
    assert.deepEqual(rejection({ grupo: GROUP, to: "2026-01-01T00:00:00Z" }), [
        { field: "from", message: "from and to must be provided together." },
    ]);
    assert.deepEqual(rejection({ grupo: GROUP, from: "2026-02-01T00:00:00Z", to: "2026-02-01T00:00:00Z" }), [
        { field: "from", message: "Must be earlier than to." },
    ]);
    assert.deepEqual(rejection({ grupo: GROUP, extra: "1" }), [{ field: "extra", message: "Unknown field." }]);
    assert.deepEqual(rejection({ grupo: "no-uuid" }), [{ field: "grupo", message: "Invalid format." }]);
    assert.deepEqual(rejection({}), [{ field: "grupo", message: "Required." }]);
});
