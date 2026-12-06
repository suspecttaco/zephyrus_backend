import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { withCachedApp } from "./support/cache-http-support.js";
import type { CachedApp } from "./support/cache-http-support.js";
import { VIEWS, viewPath } from "./support/group-view-support.js";

async function fixture(app: CachedApp) {
    const ana = await app.actor();
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const group = await app.seedGroup(ana.user, [[(await app.actor()).user, GroupRole.MEMBER]]);
    return { ana, ajeno, admin, group };
}

void test("R8: 401, 403, 404 y 400 son identicos con la cache fria y con la caliente", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, ajeno, admin, group } = await fixture(app);
        const ghost = randomUUID();
        const probe = async () => {
            const out: [number, unknown][] = [];
            for (const view of VIEWS) {
                const path = viewPath(group.id, view);
                for (const reply of [
                    await app.call("GET", path),
                    await app.call("GET", path, ajeno),
                    await app.call("GET", path.replace(group.id, ghost), ajeno),
                    await app.call("GET", path.replace(group.id, ghost), admin),
                ]) {
                    out.push([reply.status, reply.body]);
                }
            }
            const bad = await app.call("GET", `/api/v1/grupos/${group.id}/libreta?limit=0`, ana);
            out.push([bad.status, bad.body]);
            return out;
        };
        const cold = await probe();
        for (const view of VIEWS) assert.equal((await app.call("GET", viewPath(group.id, view), ana)).status, 200);
        const hot = await probe();
        assert.deepEqual(hot, cold);
        assert.deepEqual(cold.map(([status]) => status).slice(0, 4), [401, 403, 403, 404]);
        assert.equal(cold.at(-1)?.[0], 400);
    });
});

void test("R8: un usuario sin permiso no toca la cache aunque este caliente", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, ajeno, group } = await fixture(app);
        for (const view of VIEWS) await app.call("GET", viewPath(group.id, view), ana);
        const redis = app.redis;
        assert.ok(redis);
        const stats = app.layer.stats();
        const scripts = redis.scripts.length;
        for (const view of VIEWS) assert.equal((await app.call("GET", viewPath(group.id, view), ajeno)).status, 403);
        assert.equal(redis.scripts.length, scripts);
        assert.deepEqual([app.layer.stats().hits, app.layer.stats().misses], [stats.hits, stats.misses]);
    });
});

void test("R8: X-Cache aparece solo con el flag, MISS, HIT y de nuevo MISS tras escribir", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const { ana, group } = await fixture(app);
        for (const view of VIEWS) {
            const path = viewPath(group.id, view);
            assert.equal((await app.call("GET", path, ana)).headers.get("x-cache"), "MISS", view);
            assert.equal((await app.call("GET", path, ana)).headers.get("x-cache"), "HIT", view);
        }
        const created = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "x",
            amountInCents: 100,
            split: [{ userId: ana.user.id, amountInCents: 100 }],
        });
        assert.equal(created.status, 201);
        for (const view of VIEWS) {
            assert.equal((await app.call("GET", viewPath(group.id, view), ana)).headers.get("x-cache"), "MISS", view);
        }
        assert.equal((await app.call("GET", viewPath(group.id, "libreta"))).headers.get("x-cache"), null);
    });
});

void test("R8: sin el flag no existe la cabecera X-Cache en las cuatro rutas", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, group } = await fixture(app);
        for (const view of VIEWS) {
            const path = viewPath(group.id, view);
            for (let attempt = 0; attempt < 2; attempt += 1) {
                assert.equal((await app.call("GET", path, ana)).headers.get("x-cache"), null, view);
            }
        }
    });
});

void test("R8: los contadores de stats incluyen las lecturas de las vistas", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, group } = await fixture(app);
        const before = app.layer.stats();
        for (const view of VIEWS) {
            await app.call("GET", viewPath(group.id, view), ana);
            await app.call("GET", viewPath(group.id, view), ana);
        }
        const after = app.layer.stats();
        assert.equal(after.misses - before.misses, VIEWS.length);
        assert.equal(after.hits - before.hits, VIEWS.length);
    });
});
