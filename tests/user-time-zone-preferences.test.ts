import { DEFAULT_REMINDER_SETTINGS } from "../src/domain/entities/user-preferences.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";
import { rows } from "./support/entities-support.js";
import { FIXED_NOW, withPreferencesWorld } from "./support/user-preferences-http.js";

void test("N81 R1: sin zona guardada el GET trae America/Mexico_City y no persiste nada", async () => {
    await withPreferencesWorld(async (world, app) => {
        const reply = await world.mine(world.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.body.timeZone, "America/Mexico_City");
        assert.equal(reply.body.updatedAt, null);
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
    });
});

void test("N81 R1: el PATCH guarda la zona, la devuelve en el mismo objeto y el GET posterior la refleja con updatedAt", async () => {
    await withPreferencesWorld(async (world) => {
        const saved = await world.patch(world.ana, world.ana.user.id, { timeZone: "America/Mazatlan" });
        assert.equal(saved.status, 200);
        assert.deepEqual(saved.body, {
            userId: world.ana.user.id,
            currency: "MXN",
            theme: "LIGHT",
            locale: "es-MX",
            timeZone: "America/Mazatlan",
            palette: "BOSQUE",
            ...DEFAULT_REMINDER_SETTINGS,
            updatedAt: FIXED_NOW.toISOString(),
        });
        const read = await world.mine(world.ana);
        assert.equal(read.body.timeZone, "America/Mazatlan");
        assert.equal((await world.mine(world.beto)).body.timeZone, "America/Mexico_City");
    });
});

void test("N81 R1: null reinicia la zona al defecto y una zona igual a la guardada no cambia updatedAt", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { timeZone: "America/Phoenix", theme: "DARK" });
        const same = await world.patch(world.ana, world.ana.user.id, { timeZone: "America/Phoenix" });
        assert.equal(same.body.updatedAt, FIXED_NOW.toISOString());
        world.advance(60_000);
        const reset = await world.patch(world.ana, world.ana.user.id, { timeZone: null });
        assert.equal(reset.body.timeZone, "America/Mexico_City");
        assert.equal(reset.body.theme, "DARK");
        assert.equal(reset.body.updatedAt, new Date(FIXED_NOW.getTime() + 60_000).toISOString());
        const stored = await app.repos.userPreferencesRepository.findByUser(world.ana.user.id);
        assert.deepEqual(stored.explicit, { theme: "DARK" });
        assert.equal(stored.effective().timeZone, DEFAULT_TIME_ZONE);
    });
});

void test("N81 R1: el evento user_preferences.updated trae changed [timeZone] y el snapshot incluye la zona", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { timeZone: "America/Mazatlan" });
        const [event] = rows((await app.call("GET", "/api/v1/eventos?agregado=user_preferences", world.ana)).body);
        assert.equal(event.type, "user_preferences.updated");
        assert.deepEqual(event.payload, { changed: ["timeZone"] });
        const [{ event: stored }] = await app.repos.eventRepository.readAfter(0, 10);
        assert.equal((stored.before as Record<string, unknown>).timeZone, "America/Mexico_City");
        assert.equal((stored.after as Record<string, unknown>).timeZone, "America/Mazatlan");
        assert.deepEqual(Object.keys(stored.after ?? {}).sort(), [
            "cardCutOffReminders",
            "cardPaymentReminders",
            "currency",
            "debtReminders",
            "installmentChargeReminders",
            "locale",
            "palette",
            "recurringPaymentReminders",
            "reminderLeadDays",
            "theme",
            "timeZone",
            "userId",
        ]);
    });
});

void test("N81 R1: changed mantiene el orden fijo currency, locale, theme, timeZone", () => {
    const { changed } = UserPreferences.empty("11111111-1111-4111-8111-111111111111").apply(
        { timeZone: "UTC", theme: "DARK", locale: "en-US", currency: "USD" },
        FIXED_NOW,
    );
    assert.deepEqual(changed, ["currency", "locale", "theme", "timeZone"]);
});

void test("N81 R2: el dominio rechaza una zona fuera del catalogo", () => {
    assert.throws(
        () => UserPreferences.empty("11111111-1111-4111-8111-111111111111").apply({ timeZone: "UTC-7" }, FIXED_NOW),
        /timeZone is not a supported value/,
    );
});
