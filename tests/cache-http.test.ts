import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import type { Actor, Body } from "./support/entities-support.js";
import { rows } from "./support/entities-support.js";
import { startCachedApp, withCachedApp, type CachedApp } from "./support/cache-http-support.js";

async function household(app: CachedApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lector = await app.actor(UserRole.READER);
    const ajeno = await app.actor();
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const other = await app.seedGroup(ajeno.user);
    return { ana, beto, lector, ajeno, group, other, categoryId: await app.firstCategoryId() };
}

const expenseBody = (
    groupId: string,
    categoryId: string,
    payer: Actor,
    description = "Compra",
    cents = 1000,
): Body => ({
    groupId,
    categoryId,
    description,
    amountInCents: cents,
    date: "2026-11-05T12:00:00Z",
    split: [{ userId: payer.user.id, amountInCents: cents }],
});

async function text(app: CachedApp, path: string, who?: Actor): Promise<{ status: number; text: string }> {
    const response = await app.send("GET", path, { token: who?.token });
    return { status: response.status, text: await response.text() };
}

void test("R2/R9: Lector, Miembro y Administrador del hogar reciben cuerpos idénticos y la respuesta caliente es la fría byte a byte", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, beto, lector, group, categoryId } = await household(app);
        assert.equal(
            (await app.call("POST", "/api/v1/gastos", ana, expenseBody(group.id, categoryId, ana))).status,
            201,
        );
        const path = `/api/v1/gastos?grupo=${group.id}`;
        const cold = await text(app, path, ana);
        const bodies = [cold, await text(app, path, beto), await text(app, path, lector), await text(app, path, ana)];
        for (const body of bodies) {
            assert.equal(body.status, 200);
            assert.equal(body.text, cold.text);
        }
        assert.equal(app.expenses.calls.search, 1);
    });
});

void test("R2/R9: con la caché caliente, 401, 403, 404 y 400 salen igual que en frío y sin tocar el repositorio", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, ajeno, group, other } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        await text(app, path, ana);
        await text(app, path, ana);
        assert.equal(app.expenses.calls.search, 1);

        assert.equal((await text(app, path)).status, 401);
        assert.equal((await text(app, path, ajeno)).status, 403);
        assert.equal((await text(app, `/api/v1/gastos?grupo=${other.id}`, ana)).status, 403);
        assert.equal((await text(app, `/api/v1/gastos?grupo=${randomUUID()}`, admin)).status, 404);
        assert.equal((await text(app, `${path}&limit=0`, ana)).status, 400);
        assert.equal((await text(app, `${path}&x=1`, ana)).status, 400);
        assert.equal(app.expenses.calls.search, 1);

        const settlementPath = `/api/v1/liquidacionpagos?grupo=${group.id}`;
        await text(app, settlementPath, ana);
        assert.equal((await text(app, settlementPath, ajeno)).status, 403);
        assert.equal((await text(app, settlementPath)).status, 401);
        assert.equal(app.settlements.calls.search, 1);
    });
});

void test("R2: dos hogares con la misma consulta no mezclan resultados", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, ajeno, group, other, categoryId } = await household(app);
        await app.call("POST", "/api/v1/gastos", ana, expenseBody(group.id, categoryId, ana, "de A"));
        await app.call("POST", "/api/v1/gastos", ajeno, expenseBody(other.id, categoryId, ajeno, "de B"));
        for (let i = 0; i < 2; i += 1) {
            const a = await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana);
            const b = await app.call("GET", `/api/v1/gastos?grupo=${other.id}`, ajeno);
            assert.deepEqual(
                rows(a.body).map((row) => row.description),
                ["de A"],
            );
            assert.deepEqual(
                rows(b.body).map((row) => row.description),
                ["de B"],
            );
        }
    });
});

void test("R6/R7: crear, actualizar y borrar un gasto se reflejan en el siguiente listado y el otro hogar sigue en caché", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, beto, ajeno, group, other, categoryId } = await household(app);
        const list = (g: string, who: Actor) => app.call("GET", `/api/v1/gastos?grupo=${g}`, who);
        assert.equal((await list(group.id, ana)).body.total, 0);
        assert.equal((await list(other.id, ajeno)).body.total, 0);

        const created = await app.call("POST", "/api/v1/gastos", beto, expenseBody(group.id, categoryId, beto, "uno"));
        assert.equal(created.status, 201);
        assert.equal((await list(group.id, ana)).body.total, 1);
        await list(other.id, ajeno);
        assert.equal(app.expenses.calls.search, 3, "el hogar ajeno no se invalida");

        const path = `/api/v1/gastos/${String(created.body.id)}`;
        assert.equal((await app.call("PATCH", path, beto, { description: "editado" })).status, 200);
        assert.deepEqual(
            rows((await list(group.id, ana)).body).map((row) => row.description),
            ["editado"],
        );

        assert.equal((await app.call("DELETE", path, beto)).status, 204);
        assert.equal((await list(group.id, ana)).body.total, 0);
        await list(other.id, ajeno);
        assert.equal(app.expenses.calls.search, 5);
    });
});

void test("R6: liquidaciones (ambas rutas) y categorías reflejan crear, editar y borrar", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, beto, group } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        for (const base of ["/api/v1/liquidacionpagos", "/api/v1/liquidaciones"]) {
            const list = () => app.call("GET", `${base}?grupo=${group.id}`, ana);
            const before = Number((await list()).body.total);
            const created = await app.call("POST", base, beto, {
                groupId: group.id,
                fromUserId: beto.user.id,
                toUserId: ana.user.id,
                amountInCents: 700,
            });
            assert.equal(created.status, 201);
            assert.equal((await list()).body.total, before + 1);
            const path = `${base}/${String(created.body.id)}`;
            await app.call("PATCH", path, beto, { notes: "hecho" });
            assert.ok(rows((await list()).body).some((row) => row.notes === "hecho"));
            assert.equal((await app.call("DELETE", path, beto)).status, 204);
            assert.equal((await list()).body.total, before);
        }

        const categories = () => app.call("GET", "/api/v1/categoriagastos?limit=100", ana);
        const initial = Number((await categories()).body.total);
        const created = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Temporal" });
        assert.equal(created.status, 201);
        assert.equal((await categories()).body.total, initial + 1);
        const path = `/api/v1/categoriagastos/${String(created.body.id)}`;
        await app.call("PATCH", path, admin, { name: "Renombrada" });
        assert.ok(rows((await categories()).body).some((row) => row.name === "Renombrada"));
        assert.equal((await app.call("DELETE", path, admin)).status, 204);
        assert.equal((await categories()).body.total, initial);
    });
});

void test("R9: las participaciones se leen frescas: un cambio aparece en el listado de gastos sin invalidar la caché", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, beto, group, categoryId } = await household(app);
        const created = await app.call("POST", "/api/v1/gastos", ana, {
            ...expenseBody(group.id, categoryId, ana, "x", 1000),
            split: [
                { userId: ana.user.id, amountInCents: 600 },
                { userId: beto.user.id, amountInCents: 400 },
            ],
        });
        assert.equal(created.status, 201);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        const shares = async () => (rows((await app.call("GET", path, ana)).body)[0].participations as Body[]).length;
        assert.equal(await shares(), 2);
        assert.equal(await shares(), 2);
        const searches = app.expenses.calls.search;
        const betoShare = (created.body.participations as Body[]).find((share) => share.userId === beto.user.id);
        assert.equal(
            (await app.call("DELETE", `/api/v1/participaciongastos/${String(betoShare?.id)}`, ana)).status,
            204,
        );
        assert.equal(await shares(), 1);
        const added = await app.call("POST", "/api/v1/participaciongastos", ana, {
            expenseId: String(created.body.id),
            userId: beto.user.id,
            amountInCents: 400,
        });
        assert.equal(added.status, 201);
        assert.equal(await shares(), 2);
        assert.equal(app.expenses.calls.search, searches);
    });
});

void test("R7: borrar el gasto y luego el hogar deja el listado en 404", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, group, categoryId } = await household(app);
        const created = await app.call("POST", "/api/v1/gastos", ana, expenseBody(group.id, categoryId, ana));
        const path = `/api/v1/gastos?grupo=${group.id}`;
        assert.equal((await app.call("GET", path, ana)).body.total, 1);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(created.body.id)}`, ana)).status, 204);
        assert.equal((await app.call("GET", path, ana)).body.total, 0);
        assert.equal((await app.call("DELETE", `/api/v1/grupohogares/${group.id}`, ana)).status, 204);
        assert.equal((await app.call("GET", path, ana)).status, 404);
    });
});

void test("R8/R13: con Redis que lanza todo responde 200 con datos de la base y sin 5xx", async () => {
    const app = await startCachedApp({ redis: true });
    try {
        const { ana, beto, group, categoryId } = await household(app);
        if (app.redis) app.redis.failure = new Error("redis eval timed out");
        const created = await app.call("POST", "/api/v1/gastos", beto, expenseBody(group.id, categoryId, beto));
        assert.equal(created.status, 201);
        for (let i = 0; i < 3; i += 1) {
            const listed = await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana);
            assert.equal(listed.status, 200);
            assert.equal(listed.body.total, 1);
            assert.equal((await app.call("GET", "/api/v1/categoriagastos", ana)).status, 200);
        }
        const health = await app.call("GET", "/api/v1/health");
        assert.equal(health.status, 200);
        assert.equal((health.body.services as { cache: string }).cache, "degraded");
    } finally {
        await app.close();
    }
});
