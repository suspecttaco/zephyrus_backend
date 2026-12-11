import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode } from "./support/entities-support.js";
import { CURRENCIES, LOCALES, preferencesPath, withPreferencesWorld } from "./support/user-preferences-http.js";

void test("R4: sin token toda ruta responde 401 antes que cualquier otro error", async () => {
    await withPreferencesWorld(async (world, app) => {
        const id = world.ana.user.id;
        const calls: [string, string, unknown][] = [
            ["GET", preferencesPath(id), undefined],
            ["PATCH", preferencesPath(id), { currency: "USD" }],
            ["PATCH", preferencesPath(id), {}],
            ["PUT", preferencesPath(id), {}],
            ["DELETE", preferencesPath(id), undefined],
            ["GET", preferencesPath("no-es-uuid"), undefined],
            ["GET", `${preferencesPath(id)}?x=1`, undefined],
            ["GET", CURRENCIES, undefined],
            ["GET", LOCALES, undefined],
            ["POST", CURRENCIES, {}],
        ];
        for (const [method, path, body] of calls) {
            const reply = await app.call(method, path, undefined, body);
            assert.equal(reply.status, 401, `${method} ${path}`);
        }
    });
});

void test("R4: miembro, lector global y administrador leen y editan lo propio", async () => {
    await withPreferencesWorld(async (world) => {
        for (const who of [world.ana, world.lector, world.admin]) {
            world.advance(1000);
            assert.equal((await world.mine(who)).status, 200);
            const saved = await world.patch(who, who.user.id, { theme: "DARK" });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.theme, "DARK");
            assert.equal(saved.body.userId, who.user.id);
        }
    });
});

void test("R4: la comparación del id ignora mayúsculas y devuelve el id en minúsculas", async () => {
    await withPreferencesWorld(async (world) => {
        const reply = await world.get(world.ana, world.ana.user.id.toUpperCase());
        assert.equal(reply.status, 200);
        assert.equal(reply.body.userId, world.ana.user.id);
    });
});

void test("R4, R17: ajeno, inexistente y mal formado dan el mismo 404 byte a byte a los tres actores, también al administrador", async () => {
    await withPreferencesWorld(async (world) => {
        const targets = [world.ana.user.id, randomUUID(), "no-es-uuid", "0".repeat(300)];
        for (const who of [world.beto, world.lector, world.admin]) {
            const seen = new Set<string>();
            for (const target of targets) {
                for (const reply of [
                    await world.get(who, target),
                    await world.patch(who, target, { currency: "USD" }),
                ]) {
                    assert.equal(reply.status, 404, target.slice(0, 40));
                    assert.equal(errorCode(reply), "not_found");
                    seen.add(JSON.stringify(reply.body));
                }
            }
            assert.equal(seen.size, 1);
        }
    });
});

void test("R4: la víctima queda intacta tras los intentos ajenos de lectura y escritura", async () => {
    await withPreferencesWorld(async (world, app) => {
        const saved = await world.set(world.ana, { currency: "USD", theme: "DARK", locale: "en-US" });
        const events = (await app.repos.eventRepository.readAfter(0, 100)).length;
        for (const who of [world.beto, world.lector, world.admin]) {
            await world.patch(who, world.ana.user.id, { currency: "EUR", theme: null, locale: "pt-BR" });
            await world.get(who, world.ana.user.id);
        }
        assert.deepEqual((await world.mine(world.ana)).body, saved);
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, events);
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.beto.user.id)).explicit, {});
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.admin.user.id)).explicit, {});
    });
});

void test("R4: las preferencias de un usuario no aparecen en las de otro", async () => {
    await withPreferencesWorld(async (world) => {
        await world.set(world.ana, { currency: "USD" });
        await world.set(world.beto, { currency: "EUR" });
        assert.equal((await world.mine(world.ana)).body.currency, "USD");
        assert.equal((await world.mine(world.beto)).body.currency, "EUR");
        assert.equal((await world.mine(world.lector)).body.currency, "MXN");
    });
});
