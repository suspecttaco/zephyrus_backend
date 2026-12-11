import { test } from "node:test";
import assert from "node:assert/strict";
import { updateUserPreferencesSchema } from "../src/presentation/schemas/user-preferences-schemas.js";

const ok = (input: unknown) => updateUserPreferencesSchema.safeParse(input).success;

void test("R3: acepta uno, dos o los tres campos válidos y conserva solo lo enviado", () => {
    assert.deepEqual(updateUserPreferencesSchema.parse({ currency: "USD" }), { currency: "USD" });
    assert.deepEqual(updateUserPreferencesSchema.parse({ theme: "SYSTEM", locale: "es-ES" }), {
        theme: "SYSTEM",
        locale: "es-ES",
    });
    assert.deepEqual(updateUserPreferencesSchema.parse({ currency: "EUR", theme: "DARK", locale: "pt-BR" }), {
        currency: "EUR",
        theme: "DARK",
        locale: "pt-BR",
    });
});

void test("R3: null es válido por campo y cuenta como clave presente; {} no lo es", () => {
    assert.deepEqual(updateUserPreferencesSchema.parse({ currency: null }), { currency: null });
    assert.deepEqual(updateUserPreferencesSchema.parse({ currency: null, theme: null, locale: null }), {
        currency: null,
        theme: null,
        locale: null,
    });
    assert.equal(ok({}), false);
});

void test("R3: es estricto: cualquier clave desconocida se rechaza, incluida timeZone", () => {
    assert.equal(ok({ timeZone: "UTC" }), false);
    assert.equal(ok({ currency: "USD", userId: "x" }), false);
    assert.equal(ok({ currency: "USD", updatedAt: null }), false);
});

void test("R2: moneda, tema y locale solo admiten los valores exactos del catálogo", () => {
    const rejects = (key: string, values: unknown[]): void => {
        for (const value of values) assert.equal(ok({ [key]: value }), false, `${key}=${JSON.stringify(value)}`);
    };
    rejects("currency", ["usd", "JPY", "US", "", 1, true, [], {}]);
    rejects("theme", ["dark", "Light", "AUTO", "", 0]);
    rejects("locale", ["es-mx", "fr-FR", "es", "es_MX", "ES-MX", "", 3]);
});

void test("R3: el rechazo apunta al campo inválido en issues", () => {
    const result = updateUserPreferencesSchema.safeParse({ currency: "usd", locale: "fr-FR", theme: "DARK" });
    assert.ok(!result.success);
    assert.deepEqual(
        result.error.issues.map((issue) => issue.path[0]),
        ["currency", "locale"],
    );
});
