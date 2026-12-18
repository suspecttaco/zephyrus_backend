import { test } from "node:test";
import assert from "node:assert/strict";
import { SUPPORTED_TIME_ZONES } from "../src/domain/time-zone-catalog.js";
import { errorCode } from "./support/entities-support.js";
import { preferencesPath, withPreferencesWorld } from "./support/user-preferences-http.js";

const ZONES = "/api/v1/zonas-horarias";

void test("N81 R2: valores fuera del catalogo responden 400 con el envelope y no guardan nada", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const bad of [
            "america/mexico_city",
            "UTC-7",
            "GMT-7",
            "US/Pacific",
            " America/Mexico_City",
            "",
            7,
            true,
            ["UTC"],
            { zone: "UTC" },
        ]) {
            const reply = await world.patch(world.ana, world.ana.user.id, { timeZone: bad });
            assert.equal(reply.status, 400, JSON.stringify(bad));
            assert.equal(errorCode(reply), "invalid_request", JSON.stringify(bad));
        }
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
        assert.equal((await app.repos.eventRepository.readAfter(0, 10)).length, 0);
    });
});

void test("N81 R2: aceptar una zona valida junto con otra clave invalida no guarda ninguna", async () => {
    await withPreferencesWorld(async (world, app) => {
        const reply = await world.patch(world.ana, world.ana.user.id, { timeZone: "UTC", theme: "NEON" });
        assert.equal(reply.status, 400);
        assert.deepEqual((await app.repos.userPreferencesRepository.findByUser(world.ana.user.id)).explicit, {});
    });
});

void test("N81 R2: GET /zonas-horarias devuelve el catalogo ordenado con code y name, no-store, a los tres roles", async () => {
    await withPreferencesWorld(async (world, app) => {
        for (const who of [world.ana, world.lector, world.admin]) {
            const reply = await app.call("GET", ZONES, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.deepEqual(Object.keys(reply.body), ["data"]);
            const data = reply.body.data as { code: string; name: string }[];
            assert.equal(data.length, SUPPORTED_TIME_ZONES.length);
            assert.deepEqual(data, SUPPORTED_TIME_ZONES);
            assert.deepEqual(
                data.map((zone) => zone.code),
                [...data.map((zone) => zone.code)].sort(),
            );
            assert.deepEqual(
                data.find((zone) => zone.code === "America/Mexico_City"),
                {
                    code: "America/Mexico_City",
                    name: "Mexico City",
                },
            );
        }
    });
});

void test("N81 R2: /zonas-horarias exige token, rechaza parametros de consulta y responde 405 a otros metodos", async () => {
    await withPreferencesWorld(async (world, app) => {
        assert.equal((await app.call("GET", ZONES, undefined)).status, 401);
        assert.equal((await app.call("POST", ZONES, undefined, {})).status, 401);
        assert.equal((await app.call("GET", `${ZONES}?x=1`, world.ana)).status, 400);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, ZONES, world.ana, {});
            assert.equal(reply.status, 405, method);
            assert.match(reply.headers.get("allow") ?? "", /GET/);
        }
    });
});

void test("N81 R3: leer o cambiar la zona de otro usuario es el mismo 404 para miembro, lector y administrador", async () => {
    await withPreferencesWorld(async (world) => {
        await world.set(world.ana, { timeZone: "America/Mazatlan" });
        const seen = new Set<string>();
        for (const who of [world.beto, world.lector, world.admin]) {
            for (const reply of [
                await world.get(who, world.ana.user.id),
                await world.patch(who, world.ana.user.id, { timeZone: "UTC" }),
                await world.get(who, "no-es-uuid"),
            ]) {
                assert.equal(reply.status, 404);
                seen.add(JSON.stringify(reply.body));
            }
        }
        assert.equal(seen.size, 1);
        assert.equal((await world.mine(world.ana)).body.timeZone, "America/Mazatlan");
        assert.equal(preferencesPath(world.ana.user.id).endsWith("/preferencias"), true);
    });
});
