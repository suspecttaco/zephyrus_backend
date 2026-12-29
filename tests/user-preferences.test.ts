import { test } from "node:test";
import assert from "node:assert/strict";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { SUPPORTED_CURRENCIES } from "../src/domain/currency-catalog.js";
import { SUPPORTED_LOCALES } from "../src/domain/locale-catalog.js";
import { errorCode } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import {
    CURRENCIES,
    DEFAULT_BODY,
    FIXED_NOW,
    LOCALES,
    USERS,
    preferencesPath,
    withPreferencesWorld,
} from "./support/user-preferences-http.js";

void test("R1: un usuario sin fila recibe 200 con los valores por defecto, userId y updatedAt null", async () => {
    await withPreferencesWorld(async (world) => {
        const reply = await world.mine(world.ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, { userId: world.ana.user.id, ...DEFAULT_BODY });
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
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
            "updatedAt",
            "userId",
        ]);
    });
});

void test("R1: la respuesta no filtra hash, correo ni rol y GET no persiste nada", async () => {
    await withPreferencesWorld(async (world, app) => {
        const reply = await world.mine(world.ana);
        const text = JSON.stringify(reply.body);
        for (const secret of [world.ana.user.email.toString(), "passwordHash", "role", "MEMBER"]) {
            assert.ok(!text.includes(secret), secret);
        }
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
        assert.equal((await app.repos.eventRepository.readAfter(0, 10)).length, 0);
    });
});

void test("R3: PATCH parcial fusiona solo lo enviado y el GET posterior lo refleja con updatedAt del reloj inyectado", async () => {
    await withPreferencesWorld(async (world) => {
        const first = await world.patch(world.ana, world.ana.user.id, { currency: "USD" });
        assert.equal(first.status, 200);
        assert.deepEqual(first.body, {
            userId: world.ana.user.id,
            currency: "USD",
            theme: "LIGHT",
            locale: "es-MX",
            timeZone: "America/Mexico_City",
            palette: "BOSQUE",
            reminderLeadDays: 3,
            cardCutOffReminders: true,
            cardPaymentReminders: true,
            installmentChargeReminders: true,
            recurringPaymentReminders: true,
            debtReminders: true,
            updatedAt: FIXED_NOW.toISOString(),
        });
        world.advance(3_600_000);
        const second = await world.set(world.ana, { theme: "DARK", locale: "pt-BR" });
        assert.deepEqual(second, {
            userId: world.ana.user.id,
            currency: "USD",
            theme: "DARK",
            locale: "pt-BR",
            timeZone: "America/Mexico_City",
            palette: "BOSQUE",
            reminderLeadDays: 3,
            cardCutOffReminders: true,
            cardPaymentReminders: true,
            installmentChargeReminders: true,
            recurringPaymentReminders: true,
            debtReminders: true,
            updatedAt: "2026-12-10T19:00:00.000Z",
        });
        assert.deepEqual((await world.mine(world.ana)).body, second);
    });
});

void test("R3: null reinicia cada preferencia a su defecto, locale vuelve a es-MX, y las demás no se tocan", async () => {
    await withPreferencesWorld(async (world) => {
        await world.set(world.ana, { currency: "EUR", theme: "SYSTEM", locale: "en-GB" });
        world.advance(1000);
        const reset = await world.set(world.ana, { locale: null });
        assert.equal(reset.locale, "es-MX");
        assert.equal(reset.currency, "EUR");
        assert.equal(reset.theme, "SYSTEM");
        const all = await world.set(world.ana, { currency: null, theme: null, locale: null });
        assert.deepEqual(all, { userId: world.ana.user.id, ...DEFAULT_BODY, updatedAt: all.updatedAt });
        assert.notEqual(all.updatedAt, null);
    });
});

void test("R11: un PATCH sin efecto responde 200 con lo mismo, sin mover updatedAt y sin evento nuevo", async () => {
    await withPreferencesWorld(async (world, app) => {
        const saved = await world.set(world.ana, { currency: "USD" });
        const events = (await app.repos.eventRepository.readAfter(0, 100)).length;
        world.advance(86_400_000);
        for (const body of [{ currency: "USD" }, { theme: null }, { currency: "USD", locale: null }]) {
            const reply = await world.patch(world.ana, world.ana.user.id, body);
            assert.equal(reply.status, 200);
            assert.deepEqual(reply.body, saved);
        }
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, events);
    });
});

void test("R3: tema DARK, SYSTEM y LIGHT son válidos y se devuelven tal cual", async () => {
    await withPreferencesWorld(async (world) => {
        for (const theme of ["DARK", "SYSTEM", "LIGHT"]) {
            world.advance(1000);
            assert.equal((await world.set(world.ana, { theme })).theme, theme);
        }
    });
});

void test("R3: cuerpo vacío, clave desconocida, minúsculas, fuera de catálogo y tipos erróneos dan 400 con details por campo", async () => {
    await withPreferencesWorld(async (world, app) => {
        const cases: [unknown, string | undefined][] = [
            [{}, undefined],
            [{ timezone: "UTC" }, undefined],
            [{ currency: "USD", extra: 1 }, undefined],
            [{ currency: "mxn" }, "currency"],
            [{ currency: "JPY" }, "currency"],
            [{ currency: 5 }, "currency"],
            [{ currency: "" }, "currency"],
            [{ theme: "dark" }, "theme"],
            [{ theme: "BLUE" }, "theme"],
            [{ theme: true }, "theme"],
            [{ locale: "fr-FR" }, "locale"],
            [{ locale: "es-mx" }, "locale"],
            [{ locale: "es_MX" }, "locale"],
            [{ locale: ["es-MX"] }, "locale"],
            [[], undefined],
            ["USD", undefined],
            [null, undefined],
        ];
        for (const [body, field] of cases) {
            const reply = await world.patch(world.ana, world.ana.user.id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.equal(errorCode(reply), "invalid_request", JSON.stringify(body));
            const details = (reply.body.error as Body).details as { field: string }[] | undefined;
            // El analizador JSON estricto rechaza un escalar o null antes de Zod: 400 sin details por campo.
            if (typeof body !== "object" || body === null) continue;
            assert.ok(Array.isArray(details) && details.length > 0, JSON.stringify(body));
            if (field !== undefined)
                assert.ok(
                    details.some((detail) => detail.field === field),
                    JSON.stringify(body),
                );
        }
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
    });
});

void test("R15: un cuerpo inválido contra un id ajeno da 400 antes que 404 (la validación no consulta datos)", async () => {
    await withPreferencesWorld(async (world) => {
        const reply = await world.patch(world.ana, world.beto.user.id, { currency: "mxn" });
        assert.equal(reply.status, 400);
    });
});

void test("R15: cualquier parámetro de consulta es 400 en GET, PATCH y catálogos", async () => {
    await withPreferencesWorld(async (world, app) => {
        const id = world.ana.user.id;
        assert.equal((await world.get(world.ana, id, "?x=1")).status, 400);
        assert.equal((await world.patch(world.ana, id, { currency: "USD" }, "?x=1")).status, 400);
        assert.equal((await app.call("GET", `${CURRENCIES}?page=1`, world.ana)).status, 400);
        assert.equal((await app.call("GET", `${LOCALES}?q=es`, world.ana)).status, 400);
        assert.equal((await world.mine(world.ana)).body.currency, "MXN");
    });
});

void test("R15: PUT, POST y DELETE dan 405 con Allow GET, HEAD, PATCH, y los catálogos GET, HEAD", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const method of ["PUT", "POST", "DELETE"]) {
            const reply = await app.call(method, preferencesPath(world.ana.user.id), world.ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD, PATCH");
            assert.equal(errorCode(reply), "method_not_allowed");
            for (const path of [CURRENCIES, LOCALES]) {
                const other = await app.call(method, path, world.ana, {});
                assert.equal(other.status, 405, `${method} ${path}`);
                assert.equal(other.headers.get("allow"), "GET, HEAD");
            }
        }
    });
});

void test("R15: 415 con codificación no soportada y 413 con cuerpo excesivo, sin cambiar nada", async () => {
    await withPreferencesWorld(async (world, app) => {
        const url = `${app.baseURL}${preferencesPath(world.ana.user.id)}`;
        const headers = { authorization: `Bearer ${world.ana.token}` };
        const encoded = await fetch(url, {
            method: "PATCH",
            headers: { ...headers, "content-type": "application/json", "content-encoding": "rot13" },
            body: JSON.stringify({ currency: "USD" }),
        });
        assert.equal(encoded.status, 415);
        const huge = await app.send("PATCH", preferencesPath(world.ana.user.id), {
            token: world.ana.token,
            body: { currency: "USD", padding: "x".repeat(110_000) },
        });
        assert.equal(huge.status, 413);
        assert.equal((await world.mine(world.ana)).body.currency, "MXN");
    });
});

void test("R15: los 200 y los errores del recurso llevan Cache-Control no-store", async () => {
    await withPreferencesWorld(async (world) => {
        assert.equal((await world.mine(world.ana)).headers.get("cache-control"), "no-store");
        const patched = await world.patch(world.ana, world.ana.user.id, { theme: "DARK" });
        assert.equal(patched.headers.get("cache-control"), "no-store");
        assert.equal((await world.get(world.ana, world.beto.user.id)).headers.get("cache-control"), "no-store");
    });
});

void test("R10: una fila con un valor retirado del catálogo se lee con el defecto y el siguiente PATCH la depura", async () => {
    await withPreferencesWorld(async (world, app) => {
        await app.repos.userPreferencesRepository.save(
            UserPreferences.restore({
                userId: world.ana.user.id,
                raw: { currency: "JPY", locale: "fr-FR", theme: "DARK", legacy: true },
                updatedAt: FIXED_NOW,
            }),
        );
        const read = await world.mine(world.ana);
        assert.equal(read.status, 200);
        assert.equal(read.body.currency, "MXN");
        assert.equal(read.body.locale, "es-MX");
        assert.equal(read.body.theme, "DARK");
        world.advance(1000);
        await world.set(world.ana, { currency: "EUR" });
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {
            currency: "EUR",
            theme: "DARK",
        });
    });
});

void test("R7: GET /monedas devuelve el catálogo completo ordenado con code, name y minorUnits a los tres roles", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const who of [world.ana, world.lector, world.admin]) {
            const reply = await app.call("GET", CURRENCIES, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            const data = reply.body.data as Body[];
            assert.deepEqual(Object.keys(data[0]).sort(), ["code", "minorUnits", "name"]);
            assert.deepEqual(data, SUPPORTED_CURRENCIES);
        }
        const codes = ((await app.call("GET", CURRENCIES, world.ana)).body.data as Body[]).map((c) => c.code);
        assert.ok(codes.includes("MXN"));
        assert.equal(codes.length, 15);
    });
});

void test("R7, R21: GET /locales devuelve el catálogo completo ordenado con code y name a los tres roles", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const who of [world.ana, world.lector, world.admin]) {
            const reply = await app.call("GET", LOCALES, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.deepEqual(reply.body, { data: SUPPORTED_LOCALES });
        }
        const data = (await app.call("GET", LOCALES, world.ana)).body.data as Body[];
        assert.deepEqual(
            data.map((locale) => locale.code),
            ["en-GB", "en-US", "es-AR", "es-CO", "es-ES", "es-MX", "pt-BR"],
        );
        assert.deepEqual(Object.keys(data[0]).sort(), ["code", "name"]);
    });
});

void test("R7: los catálogos sin token dan 401", async () => {
    await withPreferencesWorld(async (_world, app) => {
        assert.equal((await app.call("GET", CURRENCIES)).status, 401);
        assert.equal((await app.call("GET", LOCALES)).status, 401);
        assert.equal((await app.call("POST", CURRENCIES)).status, 401);
    });
});

void test("R21: cada moneda y cada locale guardados vía HTTP se aceptan y vuelven en la lectura", async () => {
    await withPreferencesWorld(async (world) => {
        for (const currency of SUPPORTED_CURRENCIES) {
            world.advance(1000);
            assert.equal((await world.set(world.ana, { currency: currency.code })).currency, currency.code);
        }
        for (const locale of SUPPORTED_LOCALES) {
            world.advance(1000);
            assert.equal((await world.set(world.ana, { locale: locale.code })).locale, locale.code);
        }
    });
});

void test("R16: GET /usuarios/:id y /auth/me no cambian de forma tras guardar preferencias", async () => {
    await withPreferencesWorld(async (world, app) => {
        const before = await app.call("GET", `${USERS}/${world.ana.user.id}`, world.ana);
        await world.set(world.ana, { currency: "USD", theme: "DARK", locale: "en-US" });
        const after = await app.call("GET", `${USERS}/${world.ana.user.id}`, world.ana);
        assert.deepEqual(after.body, before.body);
        assert.deepEqual(Object.keys(after.body).sort(), ["createdAt", "email", "emailVerified", "id", "name", "role"]);
    });
});

void test("N94 R2, R3: sin paleta guardada el GET responde BOSQUE sin escribir ni mover updatedAt", async () => {
    await withPreferencesWorld(async (world, app) => {
        assert.equal((await world.mine(world.ana)).body.palette, "BOSQUE");
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
        const saved = await world.set(world.ana, { theme: "DARK" });
        world.advance(60_000);
        const read = (await world.mine(world.ana)).body;
        assert.equal(read.palette, "BOSQUE");
        assert.equal(read.updatedAt, saved.updatedAt);
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {
            theme: "DARK",
        });
    });
});

void test("N94 R4: el PATCH guarda la paleta, conserva las demás claves y repetirla no cambia updatedAt ni emite", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { currency: "USD" });
        for (const palette of ["MARINO", "ARCILLA", "CIRUELA", "BOSQUE"]) {
            world.advance(1000);
            const saved = await world.set(world.ana, { palette });
            assert.equal(saved.palette, palette);
            assert.equal(saved.currency, "USD");
            assert.equal((await world.mine(world.ana)).body.palette, palette);
        }
        const before = (await world.mine(world.ana)).body;
        const events = (await app.repos.eventRepository.readAfter(0, 100)).length;
        world.advance(86_400_000);
        const same = await world.patch(world.ana, world.ana.user.id, { palette: "BOSQUE" });
        assert.equal(same.status, 200);
        assert.deepEqual(same.body, before);
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, events);
    });
});

void test("N94 R5: una paleta inválida da 400 invalid_request en palette sin guardar ninguna clave", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const palette of ["marino", "", "ROJO", 3, false, { name: "MARINO" }]) {
            const reply = await world.patch(world.ana, world.ana.user.id, { currency: "USD", palette });
            assert.equal(reply.status, 400, JSON.stringify(palette));
            assert.equal(errorCode(reply), "invalid_request");
            const details = (reply.body.error as Body).details as { field: string }[];
            assert.ok(
                details.some((detail) => detail.field === "palette"),
                JSON.stringify(palette),
            );
        }
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
    });
});

void test("N94 R6, R14: null restablece la paleta y los PATCH de un cliente anterior la conservan", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { palette: "CIRUELA", currency: "EUR" });
        world.advance(1000);
        assert.equal((await world.set(world.ana, { theme: "DARK" })).palette, "CIRUELA");
        world.advance(1000);
        const legacyReset = await world.set(world.ana, { currency: null, locale: null, theme: null, timeZone: null });
        assert.equal(legacyReset.palette, "CIRUELA");
        world.advance(1000);
        assert.equal((await world.set(world.ana, { palette: null })).palette, "BOSQUE");
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
    });
});

void test("N94 R7: una paleta guardada fuera del catálogo se lee como BOSQUE y el siguiente guardado la depura", async () => {
    await withPreferencesWorld(async (world, app) => {
        await app.repos.userPreferencesRepository.save(
            UserPreferences.restore({
                userId: world.ana.user.id,
                raw: { palette: "NEON", theme: "DARK" },
                updatedAt: FIXED_NOW,
            }),
        );
        const read = await world.mine(world.ana);
        assert.equal(read.status, 200);
        assert.equal(read.body.palette, "BOSQUE");
        world.advance(1000);
        await world.set(world.ana, { currency: "EUR" });
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {
            currency: "EUR",
            theme: "DARK",
        });
    });
});

void test("N94 R9: con palette, lo ajeno e inexistente sigue dando 404 y sin sesión 401", async () => {
    await withPreferencesWorld(async (world, app) => {
        const body = { palette: "MARINO" };
        for (const who of [world.beto, world.lector, world.admin]) {
            assert.equal((await world.patch(who, world.ana.user.id, body)).status, 404);
        }
        assert.equal((await world.patch(world.ana, "not-a-uuid", body)).status, 404);
        assert.equal((await world.patch(undefined, world.ana.user.id, body)).status, 401);
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
    });
});

void test("N65 R1: los recordatorios se fijan, se conservan si no se envían y null vuelve al defecto", async () => {
    await withPreferencesWorld(async (world) => {
        const set = await world.set(world.ana, { reminderLeadDays: 0, cardPaymentReminders: false });
        assert.equal(set.reminderLeadDays, 0);
        assert.equal(set.cardPaymentReminders, false);
        assert.equal(set.debtReminders, true);
        const kept = await world.set(world.ana, { reminderLeadDays: 30 });
        assert.equal(kept.reminderLeadDays, 30);
        assert.equal(kept.cardPaymentReminders, false);
        const reset = await world.set(world.ana, { reminderLeadDays: null, cardPaymentReminders: null });
        assert.equal(reset.reminderLeadDays, 3);
        assert.equal(reset.cardPaymentReminders, true);
    });
});

void test("N65 R1: fuera de rango o de tipo responde 400 sin guardar, y las preferencias ajenas 404", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const body of [
            { reminderLeadDays: -1 },
            { reminderLeadDays: 31 },
            { reminderLeadDays: 1.5 },
            { reminderLeadDays: "3" },
            { debtReminders: "false" },
            { cardCutOffReminders: 0 },
        ]) {
            const reply = await world.patch(world.ana, world.ana.user.id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
        }
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
        const beto = await app.actor();
        assert.equal((await world.patch(beto, world.ana.user.id, { debtReminders: false })).status, 404);
    });
});
