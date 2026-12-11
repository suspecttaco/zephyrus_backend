import { test } from "node:test";
import assert from "node:assert/strict";
import {
    CURRENCY_CODES,
    DEFAULT_CURRENCY,
    SUPPORTED_CURRENCIES,
    isSupportedCurrency,
} from "../src/domain/currency-catalog.js";

// Exponente menor ISO 4217 escrito a mano: la prueba no debe derivarse del catálogo que verifica.
const ISO_MINOR_UNITS: Readonly<Record<string, number>> = {
    ARS: 2,
    AUD: 2,
    BRL: 2,
    CAD: 2,
    CHF: 2,
    COP: 2,
    CRC: 2,
    DOP: 2,
    EUR: 2,
    GBP: 2,
    GTQ: 2,
    MXN: 2,
    PEN: 2,
    USD: 2,
    UYU: 2,
    JPY: 0,
    CLP: 0,
    KWD: 3,
};

void test("R6: cada código es de tres mayúsculas, único y de 2 decimales según la tabla ISO fija", () => {
    const codes = SUPPORTED_CURRENCIES.map((currency) => currency.code);
    assert.equal(new Set(codes).size, codes.length);
    for (const currency of SUPPORTED_CURRENCIES) {
        assert.match(currency.code, /^[A-Z]{3}$/);
        assert.equal(currency.minorUnits, 2);
        assert.equal(ISO_MINOR_UNITS[currency.code], 2, `${currency.code} no tiene 2 decimales en ISO 4217`);
        assert.ok(currency.name.length > 0);
    }
});

void test("R6: el catálogo cubre las 15 monedas acordadas, está ordenado por código y contiene MXN", () => {
    const expected = "MXN USD EUR GBP CAD AUD CHF BRL ARS COP PEN UYU DOP GTQ CRC".split(" ");
    const codes = SUPPORTED_CURRENCIES.map((currency) => currency.code);
    assert.deepEqual([...codes].sort(), [...expected].sort());
    assert.deepEqual(codes, [...codes].sort());
    assert.ok(codes.includes("MXN"));
    assert.equal(DEFAULT_CURRENCY, "MXN");
    assert.deepEqual([...CURRENCY_CODES], codes);
});

void test("R6: las monedas de 0 o 3 decimales y los códigos en minúsculas no son válidos", () => {
    for (const rejected of ["JPY", "CLP", "KWD", "mxn", "MX", "", "XXX", null, undefined, 5]) {
        assert.equal(isSupportedCurrency(rejected), false, String(rejected));
    }
    assert.equal(isSupportedCurrency("USD"), true);
});

void test("R6: Intl acepta todos los códigos del catálogo", () => {
    for (const code of CURRENCY_CODES) {
        const formatted = new Intl.NumberFormat("es-MX", { style: "currency", currency: code }).format(1234.5);
        assert.ok(formatted.length > 0);
    }
});
