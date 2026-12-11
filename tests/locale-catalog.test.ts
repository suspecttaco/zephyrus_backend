import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LOCALE, LOCALE_CODES, SUPPORTED_LOCALES, isSupportedLocale } from "../src/domain/locale-catalog.js";

void test("R21: cada etiqueta tiene formato ll-RR, es única y Intl la acepta sin cambiarla", () => {
    const codes = SUPPORTED_LOCALES.map((locale) => locale.code);
    assert.equal(new Set(codes).size, codes.length);
    for (const locale of SUPPORTED_LOCALES) {
        assert.match(locale.code, /^[a-z]{2}-[A-Z]{2}$/);
        assert.deepEqual(Intl.getCanonicalLocales(locale.code), [locale.code]);
        assert.doesNotThrow(() => new Intl.NumberFormat(locale.code));
        assert.doesNotThrow(() => new Intl.DateTimeFormat(locale.code));
        assert.ok(locale.name.length > 0);
    }
});

void test("R21: el catálogo contiene las 7 etiquetas acordadas, ordenadas por código, con es-MX por defecto", () => {
    const codes = SUPPORTED_LOCALES.map((locale) => locale.code);
    assert.deepEqual(codes, ["en-GB", "en-US", "es-AR", "es-CO", "es-ES", "es-MX", "pt-BR"]);
    assert.deepEqual([...LOCALE_CODES], codes);
    assert.ok(codes.includes("es-MX"));
    assert.equal(DEFAULT_LOCALE, "es-MX");
});

void test("R21: un formato válido fuera del catálogo, una grafía distinta o un tipo erróneo no son válidos", () => {
    for (const rejected of ["fr-FR", "es-mx", "ES-MX", "es_MX", "es", "", null, undefined, 3]) {
        assert.equal(isSupportedLocale(rejected), false, String(rejected));
    }
    assert.equal(isSupportedLocale("pt-BR"), true);
});
