import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { startCachedApp } from "./support/cache-http-support.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";

const GASTOS = "/api/v1/gastos";

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const category = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Mascotas" });
    assert.equal(category.status, 201);
    const categoryId = String(category.body.id);
    const body = (overrides: Body = {}): Body => ({
        groupId: group.id,
        categoryId,
        description: "Croquetas",
        amountInCents: 1000,
        split: [{ userId: ana.user.id, amountInCents: (overrides.amountInCents as number | undefined) ?? 1000 }],
        ...overrides,
    });
    return { ana, beto, admin, group, categoryId, body };
}

void test("R7: categoryName en alta, reparto, detalle, edición, lista y alias", async () => {
    await withEntities(async (app) => {
        const { ana, group, categoryId, body } = await household(app);
        const created = await app.call("POST", GASTOS, ana, body());
        assert.equal(created.body.categoryName, "Mascotas");
        const split = await app.call("POST", "/api/v1/expenses/split", ana, {
            groupId: group.id,
            categoryId,
            description: "Arena",
            amountInCents: 500,
            splitType: "equal",
            participants: [{ userId: ana.user.id }],
        });
        assert.equal(split.body.categoryName, "Mascotas");
        const id = String(created.body.id);
        assert.equal((await app.call("GET", `${GASTOS}/${id}`, ana)).body.categoryName, "Mascotas");
        assert.equal((await app.call("GET", `/api/v1/expenses/${id}`, ana)).body.categoryName, "Mascotas");
        const edited = await app.call("PATCH", `${GASTOS}/${id}`, ana, { description: "Premios" });
        assert.equal(edited.body.categoryName, "Mascotas");
        for (const path of [GASTOS, "/api/v1/expenses"]) {
            const list = await app.call("GET", `${path}?grupo=${group.id}`, ana);
            assert.deepEqual(
                rows(list.body).map((row) => row.categoryName),
                ["Mascotas", "Mascotas"],
            );
        }
        const orphan = await app.seedExpense({ group, paidBy: ana.user, categoryId: randomUUID() });
        assert.equal((await app.call("GET", `${GASTOS}/${orphan.id}`, ana)).body.categoryName, "Unknown");
    });
});

void test("R7: con la caché activa, renombrar la categoría se refleja sin tocar el gasto", async () => {
    const app = await startCachedApp({ redis: true });
    try {
        const { ana, admin, group, categoryId, body } = await household(app);
        await app.call("POST", GASTOS, ana, body());
        const list = () => app.call("GET", `${GASTOS}?grupo=${group.id}`, ana);
        assert.equal(rows((await list()).body)[0].categoryName, "Mascotas");
        const renamed = await app.call("PATCH", `/api/v1/categoriagastos/${categoryId}`, admin, { name: "Animales" });
        assert.equal(renamed.status, 200);
        assert.equal(rows((await list()).body)[0].categoryName, "Animales");
    } finally {
        await app.close();
    }
});

void test("R8: totalInCents suma todos los gastos del filtro sin depender de la página ni del orden", async () => {
    await withEntities(async (app) => {
        const { ana, group, body } = await household(app);
        const total = async (query: string) => {
            const reply = await app.call("GET", `${GASTOS}?grupo=${group.id}${query}`, ana);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            return [reply.body.total, reply.body.totalInCents];
        };
        assert.deepEqual(await total(""), [0, 0]);
        const other = await app.firstCategoryId();
        const add = (amountInCents: number, date: string, categoryId?: string) =>
            app.call("POST", GASTOS, ana, body({ amountInCents, date, ...(categoryId ? { categoryId } : {}) }));
        await add(100, "2026-10-15T12:00:00Z");
        // 03:00 UTC del 1 de noviembre todavía es 31 de octubre en America/Mexico_City.
        await add(200, "2026-11-01T03:00:00Z");
        await add(400, "2026-11-10T12:00:00Z", other);
        const removed = await add(800, "2026-11-11T12:00:00Z");
        await app.call("DELETE", `${GASTOS}/${String(removed.body.id)}`, ana);

        assert.deepEqual(await total(""), [3, 700]);
        assert.deepEqual(await total("&limit=1&page=2&sortBy=amountInCents&order=ASC"), [3, 700]);
        assert.deepEqual(await total("&page=9"), [3, 700]);
        assert.deepEqual(await total(`&categoria=${other}`), [1, 400]);
        assert.deepEqual(await total("&mes=2026-10"), [2, 300]);
        assert.deepEqual(await total("&mes=2026-11"), [1, 400]);
        assert.deepEqual(await total("&from=2026-10-01T00:00:00Z&to=2026-10-31T00:00:00Z"), [1, 100]);
        assert.deepEqual(await total("&mes=2026-01"), [0, 0]);
    });
});

void test("R9 y R14: totalInCents del mes coincide con el reporte y un ajeno recibe 403", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, body } = await household(app);
        const add = (amountInCents: number, date: string) =>
            app.call("POST", GASTOS, ana, body({ amountInCents, date }));
        await add(300, "2026-11-01T03:00:00Z");
        await add(500, "2026-11-20T12:00:00Z");
        for (const [month, expected] of [
            ["2026-10", 300],
            ["2026-11", 500],
        ] as const) {
            const list = await app.call("GET", `${GASTOS}?grupo=${group.id}&mes=${month}`, beto);
            const report = await app.call(
                "GET",
                `/api/v1/reportes/distribucion-gastos?grupo=${group.id}&mes=${month}`,
                beto,
            );
            assert.equal(list.body.totalInCents, expected);
            assert.equal(((report.body.data as Body).household as Body).totalInCents, expected);
        }
        const ajeno = await app.actor();
        const forbidden = await app.call("GET", `${GASTOS}?grupo=${group.id}`, ajeno);
        assert.equal(forbidden.status, 403);
        assert.equal(forbidden.body.totalInCents, undefined);
    });
});

void test("R8: el repositorio rechaza una suma fuera del rango entero seguro", async () => {
    await withEntities(async (app) => {
        const { ana, group } = await household(app);
        for (let index = 0; index < 2; index += 1) {
            await app.seedExpense({ group, paidBy: ana.user, amountInCents: Number.MAX_SAFE_INTEGER });
        }
        await assert.rejects(app.repos.expenseRepository.sumAmounts({ groupId: group.id }), /safe integer range/);
    });
});
