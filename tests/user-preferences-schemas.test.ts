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

void test("R3: es estricto: cualquier clave desconocida se rechaza", () => {
    assert.equal(ok({ timezone: "UTC" }), false);
    assert.equal(ok({ time_zone: "UTC" }), false);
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

void test("N81 R2: timeZone solo admite los codigos exactos del catalogo y acepta null", () => {
    assert.equal(ok({ timeZone: "UTC" }), true);
    assert.equal(ok({ timeZone: "America/Mazatlan" }), true);
    assert.deepEqual(updateUserPreferencesSchema.parse({ timeZone: null }), { timeZone: null });
    for (const value of ["utc", "UTC-7", "US/Pacific", "America/Mexico_City ", "", 1, true, [], {}]) {
        assert.equal(ok({ timeZone: value }), false, JSON.stringify(value));
    }
});

void test("N94 R1, R5, R6: palette solo admite los cuatro valores exactos y acepta null", () => {
    for (const palette of ["BOSQUE", "MARINO", "ARCILLA", "CIRUELA", null]) {
        assert.deepEqual(updateUserPreferencesSchema.parse({ palette }), { palette });
    }
    for (const value of ["bosque", "Marino", "", "ROJO", 1, true, [], {}]) {
        const result = updateUserPreferencesSchema.safeParse({ palette: value, currency: "USD" });
        assert.ok(!result.success, JSON.stringify(value));
        assert.deepEqual(
            result.error.issues.map((issue) => issue.path[0]),
            ["palette"],
        );
    }
});

void test("N65 R1: reminderLeadDays entero de 0 a 30 y los interruptores booleanos, todos anulables", () => {
    for (const value of [0, 3, 30, null]) assert.equal(ok({ reminderLeadDays: value }), true, String(value));
    for (const value of [-1, 31, 1.5, "3", true]) assert.equal(ok({ reminderLeadDays: value }), false, String(value));
    for (const key of [
        "cardCutOffReminders",
        "cardPaymentReminders",
        "installmentChargeReminders",
        "recurringPaymentReminders",
        "debtReminders",
    ]) {
        assert.equal(ok({ [key]: false }), true, key);
        assert.equal(ok({ [key]: null }), true, key);
        assert.equal(ok({ [key]: "true" }), false, key);
    }
});
