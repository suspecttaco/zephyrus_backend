import { test } from "node:test";
import assert from "node:assert/strict";
import {
    DEFAULT_TIME_ZONE,
    SUPPORTED_TIME_ZONES,
    TIME_ZONE_CODES,
    isSupportedTimeZone,
} from "../src/domain/time-zone-catalog.js";

void test("N81 R2: cada entrada del catalogo la acepta Intl en el runtime", () => {
    for (const { code } of SUPPORTED_TIME_ZONES) {
        assert.doesNotThrow(() => new Intl.DateTimeFormat("en-US", { timeZone: code }), code);
    }
});

void test("N81 R2: contiene las zonas del producto, UTC y el defecto, sin duplicados y ordenado por code", () => {
    const codes = SUPPORTED_TIME_ZONES.map((zone) => zone.code);
    for (const required of ["America/Mexico_City", "America/Phoenix", "America/Mazatlan", "UTC"]) {
        assert.ok(codes.includes(required), required);
    }
    assert.equal(DEFAULT_TIME_ZONE, "America/Mexico_City");
    assert.equal(new Set(codes).size, codes.length);
    assert.deepEqual(codes, [...codes].sort());
    assert.deepEqual(TIME_ZONE_CODES, codes);
    assert.ok(codes.length >= 418);
});

void test("N81 R2: el catalogo cubre las zonas canonicas de Intl.supportedValuesOf", () => {
    const missing = Intl.supportedValuesOf("timeZone").filter((zone) => !isSupportedTimeZone(zone));
    assert.deepEqual(missing, []);
});

void test("N81 R2: name sale del ultimo segmento del code", () => {
    const byCode = new Map(SUPPORTED_TIME_ZONES.map((zone) => [zone.code, zone.name]));
    assert.equal(byCode.get("America/Mexico_City"), "Mexico City");
    assert.equal(byCode.get("America/Argentina/La_Rioja"), "La Rioja");
    assert.equal(byCode.get("UTC"), "UTC");
});

void test("N81 R2: rechaza mayusculas distintas, offsets, alias, espacios, vacio y no cadenas", () => {
    for (const bad of [
        "america/mexico_city",
        "AMERICA/MEXICO_CITY",
        "UTC-7",
        "GMT-7",
        "-07:00",
        "US/Pacific",
        " America/Mexico_City",
        "America/Mexico_City ",
        "",
        null,
        undefined,
        7,
        {},
    ]) {
        assert.equal(isSupportedTimeZone(bad), false, typeof bad === "string" ? bad : typeof bad);
    }
});

void test("N81 R2: el catalogo esta congelado", () => {
    assert.ok(Object.isFrozen(SUPPORTED_TIME_ZONES));
    assert.ok(Object.isFrozen(SUPPORTED_TIME_ZONES[0]));
});
