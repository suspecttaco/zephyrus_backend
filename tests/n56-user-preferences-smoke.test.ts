import { DEFAULT_REMINDER_SETTINGS } from "../src/domain/entities/user-preferences.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode, rows } from "./support/entities-support.js";
import {
    CURRENCIES,
    DEFAULT_BODY,
    LOCALES,
    USERS,
    preferencesPath,
    withPreferencesWorld,
} from "./support/user-preferences-http.js";

// Reloj fijo e inyectado: ninguna cifra depende de la fecha real.
const START = new Date("2026-12-11T15:00:00.000Z");

void test("R19, N94 R13: el recorrido completo de las preferencias sobre el servidor real en memoria", async () => {
    await withPreferencesWorld(
        async (world, app) => {
            const id = world.ana.user.id;

            const initial = await world.mine(world.ana);
            assert.equal(initial.status, 200);
            assert.deepEqual(initial.body, { userId: id, ...DEFAULT_BODY });

            const currencies = (await app.call("GET", CURRENCIES, world.ana)).body.data as { code: string }[];
            const locales = (await app.call("GET", LOCALES, world.ana)).body.data as { code: string }[];
            assert.ok(currencies.some((currency) => currency.code === "USD"));
            assert.ok(locales.some((locale) => locale.code === "en-US"));

            world.advance(60_000);
            const saved = await world.patch(world.ana, id, { currency: "USD", theme: "DARK", locale: "en-US" });
            assert.equal(saved.status, 200);
            assert.deepEqual(saved.body, {
                userId: id,
                currency: "USD",
                theme: "DARK",
                locale: "en-US",
                timeZone: "America/Mexico_City",
                palette: "BOSQUE",
                ...DEFAULT_REMINDER_SETTINGS,
                updatedAt: "2026-12-11T15:01:00.000Z",
            });
            assert.deepEqual((await world.mine(world.ana)).body, saved.body);

            world.advance(60_000);
            const reset = await world.patch(world.ana, id, { currency: null, theme: null, locale: null });
            assert.deepEqual(reset.body, { userId: id, ...DEFAULT_BODY, updatedAt: "2026-12-11T15:02:00.000Z" });
            assert.equal(reset.body.locale, "es-MX");

            const rejected = await world.patch(world.ana, id, { locale: "fr-FR" });
            assert.equal(rejected.status, 400);
            assert.equal(errorCode(rejected), "invalid_request");
            assert.equal((await world.mine(world.ana)).body.locale, "es-MX");

            assert.equal((await world.mine(world.ana)).body.palette, "BOSQUE");
            world.advance(60_000);
            assert.equal((await world.set(world.ana, { palette: "MARINO" })).palette, "MARINO");
            const badPalette = await world.patch(world.ana, id, { palette: "ROJO" });
            assert.equal(badPalette.status, 400);
            assert.equal(errorCode(badPalette), "invalid_request");
            assert.equal((await world.mine(world.ana)).body.palette, "MARINO");
            world.advance(60_000);
            assert.equal((await world.set(world.ana, { palette: null })).palette, "BOSQUE");

            await world.set(world.ana, { theme: "SYSTEM" });
            for (const who of [world.beto, world.lector, world.admin]) {
                assert.equal((await world.get(who, id)).status, 404);
                assert.equal((await world.patch(who, id, { theme: "DARK" })).status, 404);
            }
            assert.equal((await world.mine(world.ana)).body.theme, "SYSTEM");

            const own = rows((await app.call("GET", "/api/v1/eventos?agregado=user_preferences", world.ana)).body);
            assert.deepEqual(
                own.map((event) => event.type),
                Array(5).fill("user_preferences.updated"),
            );
            assert.equal(
                (await app.call("GET", "/api/v1/eventos?agregado=user_preferences", world.admin)).body.total,
                0,
            );
            assert.equal(
                (await app.call("GET", "/api/v1/bitacora?entidad=user_preferences", world.admin)).body.total,
                0,
            );

            assert.equal((await app.call("DELETE", `${USERS}/${id}`, world.admin)).status, 204);
            assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(id)).explicit, {});
            assert.equal((await app.call("GET", preferencesPath(id), world.ana)).status, 401);
        },
        {},
        START,
    );
});
