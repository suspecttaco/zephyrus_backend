import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCENT_MARKS_PATTERN, accentInsensitiveMatcher, stripAccents } from "../src/domain/search-text.js";

void test("R2/R3: quita acentos, diéresis y cedilla en formas NFC y NFD sin tocar mayúsculas", () => {
    for (const [input, expected] of [
        ["Préstamo", "Prestamo"],
        ["PRÉSTAMO", "PRESTAMO"],
        ["pingüino", "pinguino"],
        ["façade", "facade"],
        ["àâä", "aaa"],
    ] as const) {
        assert.equal(stripAccents(input.normalize("NFC")), expected);
        assert.equal(stripAccents(input.normalize("NFD")), expected);
    }
});

void test("R4: la ñ se conserva y se recompone desde NFD", () => {
    for (const text of ["Año NIÑO", "ÑOÑO"]) {
        assert.equal(stripAccents(text.normalize("NFD")), text.normalize("NFC"));
    }
    assert.equal(stripAccents("Ñandú"), "Ñandu");
    assert.notEqual(stripAccents("Año"), "Ano");
});

void test("R7: un texto de solo marcas combinantes queda vacío", () => {
    assert.equal(stripAccents("\u0301\u0308\u036f"), "");
    assert.equal(stripAccents("\u0303"), "\u0303");
    assert.equal(new RegExp(ACCENT_MARKS_PATTERN).test("\u0303"), false);
});

void test("R2/R3/R4: el comparador ignora mayúsculas y acentos en ambos sentidos y distingue la ñ", () => {
    for (const form of ["NFC", "NFD"] as const) {
        assert.equal(accentInsensitiveMatcher("JÓSÉ".normalize(form))("Jose Luis"), true);
        assert.equal(accentInsensitiveMatcher("jose")("José".normalize(form)), true);
        assert.equal(accentInsensitiveMatcher("caneria")("Cañería".normalize(form)), false);
        assert.equal(accentInsensitiveMatcher("cañeria".normalize(form))("CAÑERÍA"), true);
    }
    assert.equal(accentInsensitiveMatcher("pedro")("José"), false);
});

void test("R7: el comparador de una búsqueda de solo marcas combinantes no acepta nada", () => {
    const matches = accentInsensitiveMatcher("\u0301\u0308");
    assert.equal(matches("José"), false);
    assert.equal(matches(""), false);
});
