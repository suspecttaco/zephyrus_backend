import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainValidationError } from "../src/domain/errors.js";
import {
    DEFAULT_PREFERENCES,
    DEFAULT_REMINDER_SETTINGS,
    Palette,
    Theme,
    UserPreferences,
} from "../src/domain/entities/user-preferences.js";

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
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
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
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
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
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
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

void test("N94 R1, R3, R4: BOSQUE es la paleta por defecto y cada valor del catálogo se guarda", () => {
    const empty = UserPreferences.empty(USER);
    assert.equal(empty.effective().palette, "BOSQUE");
    assert.deepEqual(Object.values(Palette), ["BOSQUE", "MARINO", "ARCILLA", "CIRUELA"]);
    for (const palette of Object.values(Palette)) {
        const result = empty.apply({ palette }, T0);
        assert.deepEqual(result.changed, ["palette"]);
        assert.equal(result.preferences.effective().palette, palette);
    }
    const set = empty.apply({ palette: "MARINO", theme: "DARK" }, T0).preferences;
    const same = set.apply({ palette: "MARINO" }, T1);
    assert.equal(same.preferences, set);
    assert.deepEqual(same.changed, []);
});

void test("N94 R5, R6: apply rechaza paletas fuera de catálogo, null la elimina y la clave ausente la conserva", () => {
    const set = UserPreferences.empty(USER).apply({ palette: "CIRUELA", currency: "USD" }, T0).preferences;
    for (const palette of ["marino", "", "ROJO", 1, true, {}]) {
        assert.throws(() => set.apply({ palette } as never, T1), DomainValidationError, JSON.stringify(palette));
    }
    const kept = set.apply({ currency: null, locale: null, theme: null, timeZone: null }, T1).preferences;
    assert.deepEqual(kept.explicit, { palette: "CIRUELA" });
    const reset = kept.apply({ palette: null }, T1);
    assert.deepEqual(reset.changed, ["palette"]);
    assert.deepEqual(reset.preferences.explicit, {});
    assert.equal(reset.preferences.effective().palette, "BOSQUE");
});

void test("N94 R3, R7: un JSON sin paleta o con una retirada se lee como BOSQUE y el siguiente cambio la depura", () => {
    for (const raw of [{ theme: "DARK" }, { theme: "DARK", palette: "NEON" }]) {
        const restored = UserPreferences.restore({ userId: USER, raw, updatedAt: T0 });
        assert.equal(restored.effective().palette, "BOSQUE");
        assert.equal(restored.updatedAt, T0);
        assert.deepEqual(restored.apply({ currency: "EUR" }, T1).preferences.explicit, {
            currency: "EUR",
            theme: "DARK",
        });
    }
});

void test("N94 R8: changed mantiene el orden fijo currency, locale, palette, theme, timeZone", () => {
    const { changed } = UserPreferences.empty(USER).apply(
        { timeZone: "UTC", theme: "DARK", palette: "ARCILLA", locale: "en-US", currency: "USD" },
        T0,
    );
    assert.deepEqual(changed, ["currency", "locale", "palette", "theme", "timeZone"]);
});

void test("N65 R1: los recordatorios tienen defectos, admiten 0 a 30 días y null los restablece", () => {
    const empty = UserPreferences.empty(USER);
    assert.deepEqual(empty.reminderSettings(), DEFAULT_REMINDER_SETTINGS);
    assert.equal(DEFAULT_REMINDER_SETTINGS.reminderLeadDays, 3);
    for (const reminderLeadDays of [0, 30]) {
        assert.equal(empty.apply({ reminderLeadDays }, T0).preferences.effective().reminderLeadDays, reminderLeadDays);
    }
    for (const patch of [{ reminderLeadDays: -1 }, { reminderLeadDays: 31 }, { reminderLeadDays: 2.5 }]) {
        assert.throws(() => empty.apply(patch, T0), DomainValidationError, JSON.stringify(patch));
    }
    assert.throws(() => empty.apply({ debtReminders: 1 } as never, T0), DomainValidationError);
    const off = empty.apply({ debtReminders: false, reminderLeadDays: 0 }, T0);
    assert.deepEqual(off.changed, ["debtReminders", "reminderLeadDays"]);
    const reset = off.preferences.apply({ debtReminders: null }, T1).preferences;
    assert.deepEqual(reset.explicit, { reminderLeadDays: 0 });
    assert.equal(reset.reminderSettings().debtReminders, true);
    const dirty = UserPreferences.restore({
        userId: USER,
        raw: { reminderLeadDays: 99, cardCutOffReminders: "no" },
        updatedAt: T0,
    });
    assert.deepEqual(dirty.explicit, {});
});
