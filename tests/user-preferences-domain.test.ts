import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainValidationError } from "../src/domain/errors.js";
import { DEFAULT_PREFERENCES, Theme, UserPreferences } from "../src/domain/entities/user-preferences.js";

const USER = "11111111-1111-4111-8111-111111111111";
const T0 = new Date("2026-12-10T18:00:00.000Z");
const T1 = new Date("2026-12-11T18:00:00.000Z");

void test("R5: sin preferencias guardadas los valores efectivos son los de por defecto y updatedAt es null", () => {
    const empty = UserPreferences.empty(USER.toUpperCase());
    assert.equal(empty.userId, USER);
    assert.equal(empty.updatedAt, null);
    assert.deepEqual(empty.explicit, {});
    assert.deepEqual(empty.effective(), {
        currency: "MXN",
        theme: "LIGHT",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
    });
    assert.deepEqual(DEFAULT_PREFERENCES, empty.effective());
});

void test("R3: apply fusiona solo las claves enviadas y marca updatedAt con el reloj recibido", () => {
    const first = UserPreferences.empty(USER).apply({ currency: "USD" }, T0);
    assert.deepEqual(first.changed, ["currency"]);
    assert.deepEqual(first.preferences.explicit, { currency: "USD" });
    assert.equal(first.preferences.updatedAt, T0);

    const second = first.preferences.apply({ theme: Theme.DARK, locale: "en-US" }, T1);
    assert.deepEqual(second.changed, ["locale", "theme"]);
    assert.deepEqual(second.preferences.effective(), {
        currency: "USD",
        theme: "DARK",
        locale: "en-US",
        timeZone: "America/Mexico_City",
    });
    assert.equal(second.preferences.updatedAt, T1);
    assert.deepEqual(first.preferences.explicit, { currency: "USD" });
});

void test("R3: null reinicia la preferencia al valor por defecto eliminando la clave explícita", () => {
    const set = UserPreferences.empty(USER).apply(
        { currency: "EUR", locale: "pt-BR", theme: "SYSTEM" },
        T0,
    ).preferences;
    const reset = set.apply({ locale: null }, T1);
    assert.deepEqual(reset.changed, ["locale"]);
    assert.equal(reset.preferences.effective().locale, "es-MX");
    assert.deepEqual(reset.preferences.explicit, { currency: "EUR", theme: "SYSTEM" });
});

void test("R11: un cambio sin efecto devuelve la misma instancia y deja updatedAt intacto", () => {
    const set = UserPreferences.empty(USER).apply({ currency: "USD" }, T0).preferences;
    for (const patch of [{ currency: "USD" }, { theme: null }, {}, { currency: "USD", locale: null }]) {
        const result = set.apply(patch, T1);
        assert.equal(result.preferences, set);
        assert.deepEqual(result.changed, []);
        assert.equal(result.preferences.updatedAt, T0);
    }
    const empty = UserPreferences.empty(USER);
    assert.equal(empty.apply({ currency: null }, T1).preferences, empty);
});

void test("R12: fijar explícitamente el valor que ya era el defecto cuenta como cambio", () => {
    const result = UserPreferences.empty(USER).apply({ currency: "MXN" }, T0);
    assert.deepEqual(result.changed, ["currency"]);
    assert.deepEqual(result.preferences.explicit, { currency: "MXN" });
    assert.equal(result.preferences.updatedAt, T0);
});

void test("R2: apply rechaza valores fuera de catálogo con DomainValidationError y no modifica la instancia", () => {
    const base = UserPreferences.empty(USER);
    const invalid = [
        { currency: "mxn" },
        { currency: "JPY" },
        { theme: "dark" },
        { locale: "fr-FR" },
        { locale: "es-mx" },
    ];
    for (const patch of invalid) {
        assert.throws(() => base.apply(patch as never, T0), DomainValidationError, JSON.stringify(patch));
    }
    assert.deepEqual(base.explicit, {});
});

void test("R10: restore ignora claves desconocidas, valores retirados del catálogo, tipos erróneos y raw no objeto", () => {
    const restored = UserPreferences.restore({
        userId: USER,
        raw: { currency: "JPY", theme: "DARK", locale: 5, extra: true, nested: { a: 1 } },
        updatedAt: T0,
    });
    assert.deepEqual(restored.explicit, { theme: "DARK" });
    assert.deepEqual(restored.effective(), {
        currency: "MXN",
        theme: "DARK",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
    });
    assert.equal(restored.updatedAt, T0);
    for (const raw of [null, undefined, "x", 7, [], ["USD"], true]) {
        assert.deepEqual(UserPreferences.restore({ userId: USER, raw, updatedAt: null }).explicit, {});
    }
});

void test("R10: el siguiente apply que cambia algo guarda solo claves válidas (depura lo ya inválido)", () => {
    const dirty = UserPreferences.restore({
        userId: USER,
        raw: { currency: "JPY", theme: "LIGHT", legacy: 1 },
        updatedAt: T0,
    });
    const next = dirty.apply({ locale: "es-ES" }, T1).preferences;
    assert.deepEqual(next.explicit, { theme: "LIGHT", locale: "es-ES" });
    assert.deepEqual(Object.keys(next.explicit).sort(), ["locale", "theme"]);
});
