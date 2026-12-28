import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp } from "./support/entities-support.js";

async function household(app: EntitiesApp) {
    const [ana, beto, lector, ajeno, admin] = [
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(UserRole.SYSTEM_ADMIN),
    ];
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const path = (query = "", id = group.id) => `/api/v1/grupos/${id}/libreta${query}`;
    const expense = async (who: Actor, description: string, amountInCents = 100) => {
        const reply = await app.call("POST", "/api/v1/gastos", who, {
            groupId: group.id,
            categoryId,
            description,
            amountInCents,
            split: [{ userId: who.user.id, amountInCents }],
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    return { ana, beto, lector, ajeno, admin, group, path, expense };
}

void test("R6: 200 con envelope plano, no-store, forma exacta y orden por fecha desc con gastos y prestamos", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, path, expense } = await household(app);
        const expenseId = await expense(ana, "Despensa", 300);
        const loan = await app.call("POST", "/api/v1/prestamos", ana, {
            groupId: group.id,
            lenderId: ana.user.id,
            borrowerId: beto.user.id,
            amountInCents: 500,
            description: "Prestamo",
        });
        assert.equal(loan.status, 201, JSON.stringify(loan.body));
        const reply = await app.call("GET", path(), beto);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), ["data", "limit", "page", "total", "totalPages"]);
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total, reply.body.totalPages], [1, 20, 2, 1]);
        const items = rows(reply.body);
        assert.deepEqual(items.map((item) => item.type).sort(), ["expense", "loan"]);
        const dates = items.map((item) => String(item.date));
        assert.deepEqual(dates, [...dates].sort().reverse());
        const entryOf = items.find((item) => item.id === expenseId);
        assert.ok(entryOf);
        assert.deepEqual(Object.keys(entryOf).sort(), [
            "amountInCents",
            "date",
            "description",
            "id",
            "implicitPayerShareInCents",
            "involvedUserIds",
            "type",
        ]);
        assert.equal(entryOf.amountInCents, 300);
        assert.equal(entryOf.description, "Despensa");
        assert.match(String(entryOf.date), /^\d{4}-\d{2}-\d{2}T.*Z$/);
    });
});

void test("R6: un hogar vacio da 200 con total 0 y totalPages 0", async () => {
    await withEntities(async (app) => {
        const { ana, path } = await household(app);
        assert.deepEqual((await app.call("GET", path(), ana)).body, {
            data: [],
            page: 1,
            limit: 20,
            total: 0,
            totalPages: 0,
        });
    });
});

void test("R6: pagina con page y limit y no incluye gastos borrados", async () => {
    await withEntities(async (app) => {
        const { ana, path, expense } = await household(app);
        const ids = [];
        for (const name of ["a", "b", "c", "d", "e"]) ids.push(await expense(ana, name));
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${ids[0]}`, ana)).status, 204);
        const first = await app.call("GET", path("?limit=2&page=1"), ana);
        const last = await app.call("GET", path("?limit=2&page=2"), ana);
        assert.deepEqual([first.body.total, first.body.totalPages, rows(first.body).length], [4, 2, 2]);
        assert.equal(rows(last.body).length, 2);
        const seen = [...rows(first.body), ...rows(last.body)].map((item) => item.id);
        assert.ok(!seen.includes(ids[0]));
        assert.equal(new Set(seen).size, 4);
        assert.equal((await app.call("GET", path("?limit=2&page=9"), ana)).body.data instanceof Array, true);
    });
});

void test("R6: miembro y lector leen; el ajeno, incluido el administrador del sistema, recibe el mismo 403 que un hogar inexistente", async () => {
    await withEntities(async (app) => {
        const { ana, beto, lector, ajeno, admin, path } = await household(app);
        for (const who of [ana, beto, lector]) assert.equal((await app.call("GET", path(), who)).status, 200);
        assert.equal((await app.call("GET", path(), admin)).status, 403);
        const foreign = await app.call("GET", path(), ajeno);
        const ghost = await app.call("GET", path("", randomUUID()), ajeno);
        const malformed = await app.call("GET", path("", "no-es-uuid"), ajeno);
        assert.deepEqual([foreign.status, ghost.status, malformed.status], [403, 403, 403]);
        assert.deepEqual(foreign.body, ghost.body);
        assert.deepEqual(foreign.body, malformed.body);
        assert.equal(errorCode(foreign), "forbidden");
        const adminGhost = await app.call("GET", path("", randomUUID()), admin);
        const adminBad = await app.call("GET", path("", "no-es-uuid"), admin);
        assert.deepEqual([adminGhost.status, adminBad.status], [403, 403]);
        assert.equal((await app.call("GET", path())).status, 401);
    });
});

void test("R6: parametros extra, repetidos o mal formados dan 400 antes de autorizar, sin depender de la pertenencia", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, path } = await household(app);
        for (const query of [
            "?x=1",
            "?page=1&page=2",
            "?limit=0",
            "?limit=101",
            "?page=abc",
            "?page=0",
            "?sortBy=id",
        ]) {
            const reply = await app.call("GET", path(query), ana);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
        assert.equal((await app.call("GET", path("?x=1"), ajeno)).status, 400);
        assert.equal((await app.call("GET", path("?x=1", randomUUID()), ajeno)).status, 400);
    });
});

void test("R6: 405 con Allow, HEAD como GET sin cuerpo y sin sub-rutas ni alias", async () => {
    await withEntities(async (app) => {
        const { ana, group, path } = await household(app);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, path(), ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
        }
        const head = await app.call("HEAD", path(), ana);
        assert.equal(head.status, 200);
        assert.equal((await app.call("GET", `${path()}/${randomUUID()}`, ana)).status, 404);
        assert.equal((await app.call("GET", `/api/v1/groups/${group.id}/ledger`, ana)).status, 404);
    });
});
