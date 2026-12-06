import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import type { Actor } from "./support/entities-support.js";
import { withCachedApp, type CachedApp } from "./support/cache-http-support.js";
import { GroupRole } from "../src/domain/enums.js";

async function fixture(app: CachedApp) {
    const ana = await app.actor();
    const group = await app.seedGroup(ana.user, [[(await app.actor()).user, GroupRole.MEMBER]]);
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    return { ana, admin, group };
}

const xcache = async (app: CachedApp, path: string, who: Actor) =>
    (await app.call("GET", path, who)).headers.get("x-cache");

void test("R12: con el flag activo: MISS, HIT y de nuevo MISS tras una escritura", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const { ana, group } = await fixture(app);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        assert.equal(await xcache(app, path, ana), "MISS");
        assert.equal(await xcache(app, path, ana), "HIT");
        const created = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "x",
            amountInCents: 100,
            date: "2026-11-05T12:00:00Z",
            split: [{ userId: ana.user.id, amountInCents: 100 }],
        });
        assert.equal(created.status, 201);
        assert.equal(created.headers.get("x-cache"), null);
        assert.equal(await xcache(app, path, ana), "MISS");
        assert.equal(await xcache(app, path, ana), "HIT");
    });
});

void test("R12: liquidaciones y catálogo llevan la cabecera y un bypass la marca BYPASS", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const { ana, group } = await fixture(app);
        const settlements = `/api/v1/liquidaciones?grupo=${group.id}`;
        assert.equal(await xcache(app, settlements, ana), "MISS");
        assert.equal(await xcache(app, settlements, ana), "HIT");
        assert.equal(await xcache(app, "/api/v1/categoriagastos", ana), "MISS");
        assert.equal(await xcache(app, "/api/v1/categoriagastos", ana), "HIT");
        await app.layer.repositories.expenseRepository.search({ page: 1, limit: 5 });
        assert.equal(app.layer.stats().bypass, 1);
    });
});

void test("R12: solo los listados cacheados llevan X-Cache", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const { ana, group } = await fixture(app);
        await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana);
        for (const path of ["/api/v1/health", `/api/v1/grupohogares/${group.id}`, "/api/v1/usuarios/me"]) {
            assert.equal(await xcache(app, path, ana), null, path);
        }
        assert.equal(await xcache(app, `/api/v1/gastos?grupo=${group.id}&limit=0`, ana), null);
    });
});

void test("R12: los DELETE con guardas transaccionales no llevan X-Cache y los listados siguen marcados", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        assert.equal(await xcache(app, path, ana), "MISS");

        const removed = await app.call("DELETE", `/api/v1/grupohogares/${group.id}/miembros/${beto.user.id}`, ana);
        assert.equal(removed.status, 204);
        assert.equal(removed.headers.get("x-cache"), null);

        assert.equal(await xcache(app, path, ana), "HIT");
        const deleted = await app.call("DELETE", `/api/v1/grupohogares/${group.id}`, ana);
        assert.equal(deleted.status, 204);
        assert.equal(deleted.headers.get("x-cache"), null);
    });
});

void test("R12: el DELETE de una categoría no lleva X-Cache", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const created = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Temporal" });
        assert.equal(created.status, 201);
        const id = (created.body as { id: string }).id;
        const removed = await app.call("DELETE", `/api/v1/categoriagastos/${id}`, admin);
        assert.equal(removed.status, 204);
        assert.equal(removed.headers.get("x-cache"), null);
    });
});

void test("R12: sin el flag no existe la cabecera aunque la caché esté activa", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, group } = await fixture(app);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        assert.equal(await xcache(app, path, ana), null);
        assert.equal(await xcache(app, path, ana), null);
        assert.equal(app.layer.stats().hits, 1);
    });
});

void test("R12: los resultados no se mezclan entre peticiones concurrentes", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const { ana, group } = await fixture(app);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        await app.call("GET", path, ana);
        const results = await Promise.all(
            Array.from({ length: 10 }, async (_, index) =>
                index % 2 === 0
                    ? xcache(app, path, ana)
                    : xcache(app, `/api/v1/gastos?grupo=${group.id}&limit=${String(index + 1)}`, ana),
            ),
        );
        assert.deepEqual(
            results.map((value) => value === "HIT"),
            [true, false, true, false, true, false, true, false, true, false],
        );
    });
});
