import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

const PATHS = ["/api/v1/presupuestos"] as const;
const NOV = { periodStart: "2026-11-01T06:00:00.000Z", periodEnd: "2026-12-01T06:00:00.000Z" };

interface World {
    app: EntitiesApp;
    ana: Actor;
    beto: Actor;
    lector: Actor;
    carla: Actor;
    admin: Actor;
    groupId: string;
    categoryId: string;
    otherCategoryId: string;
    body: (overrides?: Body) => Body;
}

async function withWorld(run: (world: World) => Promise<void>): Promise<void> {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const lector = await app.actor(UserRole.READER);
        const carla = await app.actor();
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const group = await app.seedGroup(ana.user, [
            [beto.user, GroupRole.MEMBER],
            [lector.user, GroupRole.READER],
        ]);
        const page = await app.repos.expenseCategoryRepository.list({ page: 1, limit: 2 });
        const [category, other] = page.items;
        const body = (overrides: Body = {}): Body => ({
            groupId: group.id,
            categoryId: category.id,
            limitAmountInCents: 50_000,
            ...NOV,
            ...overrides,
        });
        await run({
            app,
            ana,
            beto,
            lector,
            carla,
            admin,
            groupId: group.id,
            categoryId: category.id,
            otherCategoryId: other.id,
            body,
        });
    });
}

for (const path of PATHS) {
    void test(`R3 ${path}: el administrador del hogar crea y recibe el BudgetDto completo con 201`, async () => {
        await withWorld(async ({ app, ana, groupId, categoryId, body }) => {
            const reply = await app.call("POST", path, ana, body());
            assert.equal(reply.status, 201);
            assert.deepEqual(Object.keys(reply.body).sort(), [
                "categoryId",
                "createdAt",
                "createdBy",
                "groupId",
                "id",
                "limitAmountInCents",
                "periodEnd",
                "periodStart",
            ]);
            assert.deepEqual(
                [reply.body.groupId, reply.body.categoryId, reply.body.createdBy, reply.body.limitAmountInCents],
                [groupId, categoryId, ana.user.id, 50_000],
            );
            assert.equal(reply.body.periodStart, NOV.periodStart);
            assert.equal(reply.body.periodEnd, NOV.periodEnd);
            assert.equal(reply.headers.get("cache-control"), "no-store");
        });
    });
}

void test("R3: el mismo cuerpo repetido por cualquiera de las dos rutas da 409 conflict", async () => {
    await withWorld(async ({ app, ana, body }) => {
        assert.equal((await app.call("POST", PATHS[0], ana, body())).status, 201);
        for (const path of PATHS) {
            const again = await app.call("POST", path, ana, body());
            assert.equal(again.status, 409);
            assert.equal(errorCode(again), "conflict");
        }
        const partial = await app.call("POST", PATHS[0], ana, body({ periodStart: "2026-11-30T06:00:00.000Z" }));
        assert.equal(partial.status, 409);
    });
});

void test("R3: periodos adyacentes, otra categoría y otro hogar coexisten con 201", async () => {
    await withWorld(async ({ app, ana, beto, groupId, otherCategoryId, body }) => {
        assert.equal((await app.call("POST", PATHS[0], ana, body())).status, 201);
        const adjacent = body({ periodStart: NOV.periodEnd, periodEnd: "2027-01-01T06:00:00.000Z" });
        assert.equal((await app.call("POST", PATHS[0], ana, adjacent)).status, 201);
        assert.equal((await app.call("POST", PATHS[0], ana, body({ categoryId: otherCategoryId }))).status, 201);
        const elsewhere = await app.seedGroup(beto.user);
        assert.equal((await app.call("POST", PATHS[0], beto, body({ groupId: elsewhere.id }))).status, 201);
        const mine = await app.call("GET", `${PATHS[0]}?grupo=${groupId}`, ana);
        assert.equal(mine.body.total, 3);
    });
});

void test("R3: cuerpos inválidos dan 400 invalid_request sin eco del valor", async () => {
    await withWorld(async ({ app, ana, body }) => {
        const invalid: Body[] = [
            body({ limitAmountInCents: 0 }),
            body({ limitAmountInCents: -5 }),
            body({ limitAmountInCents: 1.5 }),
            body({ limitAmountInCents: "100" }),
            body({ periodStart: "2026-11-01" }),
            body({ periodEnd: "no-es-fecha" }),
            body({ groupId: "no-uuid" }),
            body({ categoryId: 7 }),
            body({ extra: "SECRETO-ECO" }),
            {},
        ];
        for (const payload of invalid) {
            const reply = await app.call("POST", PATHS[0], ana, payload);
            assert.equal(reply.status, 400, JSON.stringify(payload));
            assert.equal(errorCode(reply), "invalid_request");
            assert.doesNotMatch(JSON.stringify(reply.body), /SECRETO-ECO|no-es-fecha/);
        }
    });
});

void test("R3: autorización 401 y 403, también al administrador del sistema ajeno", async () => {
    await withWorld(async ({ app, ana, beto, lector, carla, admin, body }) => {
        assert.equal((await app.call("POST", PATHS[0], undefined, body())).status, 401);
        for (const who of [beto, lector, carla]) {
            assert.equal((await app.call("POST", PATHS[0], who, body())).status, 403);
        }
        const unknown = body({ groupId: randomUUID() });
        assert.equal((await app.call("POST", PATHS[0], ana, unknown)).status, 403);
        assert.equal((await app.call("POST", PATHS[0], admin, unknown)).status, 403);
        assert.equal((await app.call("POST", PATHS[0], admin, body())).status, 403);
    });
});

void test("R3: categoría inexistente, periodo invertido y periodo de más de 366 días dan 422", async () => {
    await withWorld(async ({ app, ana, body }) => {
        const cases: [string, Body][] = [
            ["categoría", body({ categoryId: randomUUID() })],
            ["invertido", body({ periodEnd: "2026-10-01T06:00:00.000Z" })],
            ["vacío", body({ periodEnd: NOV.periodStart })],
            ["367 días", body({ periodEnd: "2027-11-03T06:00:00.000Z" })],
        ];
        for (const [label, payload] of cases) {
            const reply = await app.call("POST", PATHS[0], ana, payload);
            assert.equal(reply.status, 422, label);
            assert.equal(errorCode(reply), "unprocessable_entity", label);
        }
        const exact = body({ periodStart: "2026-01-01T06:00:00.000Z", periodEnd: "2027-01-02T06:00:00.000Z" });
        assert.equal((await app.call("POST", PATHS[0], ana, exact)).status, 201);
    });
});

void test("R5: dos POST simultáneos idénticos dan exactamente un 201 y un 409, y una sola fila", async () => {
    await withWorld(async ({ app, ana, groupId, body }) => {
        const replies = await Promise.all([
            app.call("POST", PATHS[0], ana, body()),
            app.call("POST", PATHS[0], ana, body()),
            app.call("POST", PATHS[0], ana, body()),
        ]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409, 409]);
        const stored = await app.repos.budgetRepository.search({ groupId, page: 1, limit: 10 });
        assert.equal(stored.total, 1);
    });
});

async function seedBudgets(world: World): Promise<Record<string, string>> {
    const { app, ana, otherCategoryId, body } = world;
    const ids: Record<string, string> = {};
    const plan: [string, Body][] = [
        [
            "oct",
            body({
                periodStart: "2026-10-01T06:00:00.000Z",
                periodEnd: "2026-11-01T06:00:00.000Z",
                limitAmountInCents: 300,
            }),
        ],
        ["nov", body({ limitAmountInCents: 100 })],
        ["dic", body({ periodStart: NOV.periodEnd, periodEnd: "2027-01-01T06:00:00.000Z", limitAmountInCents: 200 })],
        ["otraNov", body({ categoryId: otherCategoryId, limitAmountInCents: 400 })],
    ];
    for (const [name, payload] of plan) {
        const reply = await app.call("POST", PATHS[0], ana, payload);
        assert.equal(reply.status, 201, name);
        ids[name] = String(reply.body.id);
    }
    return ids;
}

const idsOf = (body: Body): unknown[] => rows(body).map((row) => row.id);

void test("R7: cada filtro solo y combinado, con total y totalPages", async () => {
    await withWorld(async (world) => {
        const { app, lector, groupId, categoryId, otherCategoryId } = world;
        const ids = await seedBudgets(world);
        const get = (query: string) => app.call("GET", `${PATHS[0]}?grupo=${groupId}${query}`, lector);

        const all = await get("&sortBy=limitAmountInCents&order=asc");
        assert.equal(all.status, 200);
        assert.deepEqual(idsOf(all.body), [ids.nov, ids.dic, ids.oct, ids.otraNov]);
        assert.deepEqual([all.body.page, all.body.limit, all.body.total, all.body.totalPages], [1, 20, 4, 1]);

        const byCategory = await get(`&categoria=${otherCategoryId}`);
        assert.deepEqual(idsOf(byCategory.body), [ids.otraNov]);

        const november = await get("&mes=2026-11&sortBy=limitAmountInCents&order=asc");
        assert.deepEqual(idsOf(november.body), [ids.nov, ids.otraNov]);
        const octoberBorder = await get("&mes=2026-10&sortBy=limitAmountInCents&order=asc");
        assert.deepEqual(idsOf(octoberBorder.body), [ids.oct]);
        const december = await get("&mes=2026-12");
        assert.deepEqual(idsOf(december.body), [ids.dic]);
        assert.deepEqual(idsOf((await get("&mes=2027-02")).body), []);

        const combined = await get(`&mes=2026-11&categoria=${categoryId}`);
        assert.deepEqual(idsOf(combined.body), [ids.nov]);
    });
});

void test("R7: mes numérico usa el año en curso y se solapa con periodos que cruzan meses", async () => {
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const group = await app.seedGroup(ana.user);
            const categoryId = await app.firstCategoryId();
            const created = await app.call("POST", PATHS[0], ana, {
                groupId: group.id,
                categoryId,
                limitAmountInCents: 10,
                periodStart: "2026-11-20T06:00:00.000Z",
                periodEnd: "2027-01-10T06:00:00.000Z",
            });
            assert.equal(created.status, 201);
            for (const [month, expected] of [
                ["11", 1],
                ["12", 1],
                ["1", 0],
                ["10", 0],
            ] as const) {
                const reply = await app.call("GET", `${PATHS[0]}?grupo=${group.id}&mes=${month}`, ana);
                assert.equal(reply.body.total, expected, `mes ${month}`);
            }
            assert.equal((await app.call("GET", `${PATHS[0]}?grupo=${group.id}&mes=2027-01`, ana)).body.total, 1);
        },
        { now: () => new Date("2026-11-15T12:00:00Z") },
    );
});

void test("R7: paginación en páginas 1, 2 y vacía, con total y totalPages", async () => {
    await withWorld(async (world) => {
        const { app, lector, groupId } = world;
        const ids = await seedBudgets(world);
        const page = (n: number) =>
            app.call("GET", `${PATHS[0]}?grupo=${groupId}&limit=3&page=${String(n)}&sortBy=limitAmountInCents`, lector);
        const first = await page(1);
        const second = await page(2);
        const third = await page(3);
        assert.deepEqual(idsOf(first.body), [ids.otraNov, ids.oct, ids.dic]);
        assert.deepEqual(idsOf(second.body), [ids.nov]);
        assert.deepEqual(idsOf(third.body), []);
        for (const reply of [first, second, third]) {
            assert.deepEqual([reply.body.total, reply.body.totalPages], [4, 2]);
        }
    });
});

void test("R7: cada sortBy ordena en ambas direcciones, con periodStart desc por defecto", async () => {
    await withWorld(async (world) => {
        const { app, lector, groupId } = world;
        const ids = await seedBudgets(world);
        const order = async (sortBy: string, direction: string) =>
            idsOf(
                (await app.call("GET", `${PATHS[0]}?grupo=${groupId}&sortBy=${sortBy}&order=${direction}`, lector))
                    .body,
            );
        assert.deepEqual(await order("limitAmountInCents", "ASC"), [ids.nov, ids.dic, ids.oct, ids.otraNov]);
        assert.deepEqual(await order("limitAmountInCents", "desc"), [ids.otraNov, ids.oct, ids.dic, ids.nov]);
        assert.deepEqual(await order("periodStart", "asc"), [ids.oct, ids.nov, ids.otraNov, ids.dic]);
        assert.deepEqual(await order("periodStart", "DESC"), [ids.dic, ids.otraNov, ids.nov, ids.oct]);
        assert.deepEqual(await order("createdAt", "asc"), [ids.oct, ids.nov, ids.dic, ids.otraNov]);
        assert.deepEqual(await order("createdAt", "desc"), [ids.otraNov, ids.dic, ids.nov, ids.oct]);
        const sortedIds = [...Object.values(ids)].sort();
        assert.deepEqual(await order("id", "asc"), sortedIds);
        assert.deepEqual(await order("id", "desc"), [...sortedIds].reverse());
        const defaults = await app.call("GET", `${PATHS[0]}?grupo=${groupId}`, lector);
        assert.deepEqual(idsOf(defaults.body), [ids.dic, ids.otraNov, ids.nov, ids.oct]);
    });
});

void test("R7: cualquier violación de la consulta da 400 invalid_request sin eco", async () => {
    await withWorld(async ({ app, lector, groupId }) => {
        const queries = [
            "",
            `?grupo=${groupId}&x=1`,
            `?grupo=${groupId}&grupo=${groupId}`,
            "?grupo=no-uuid",
            `?grupo=${groupId}&categoria=ECO-SECRETO`,
            `?grupo=${groupId}&sortBy=ECO-SECRETO`,
            `?grupo=${groupId}&order=up`,
            `?grupo=${groupId}&limit=0`,
            `?grupo=${groupId}&limit=101`,
            `?grupo=${groupId}&page=0`,
            `?grupo=${groupId}&mes=13`,
            `?grupo=${groupId}&mes=ECO-SECRETO`,
        ];
        for (const query of queries) {
            const reply = await app.call("GET", `${PATHS[0]}${query}`, lector);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
            assert.doesNotMatch(JSON.stringify(reply.body), /ECO-SECRETO/);
        }
    });
});

void test("R4: los tres roles del hogar leen; ajenos e inexistentes 403, también el administrador del sistema, y anónimo 401", async () => {
    await withWorld(async (world) => {
        const { app, ana, beto, lector, carla, admin, groupId } = world;
        await seedBudgets(world);
        for (const who of [ana, beto, lector]) {
            const reply = await app.call("GET", `${PATHS[0]}?grupo=${groupId}`, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 4);
        }
        assert.equal((await app.call("GET", `${PATHS[0]}?grupo=${groupId}`, carla)).status, 403);
        assert.equal((await app.call("GET", `${PATHS[0]}?grupo=${randomUUID()}`, carla)).status, 403);
        assert.equal((await app.call("GET", `${PATHS[0]}?grupo=${groupId}`, admin)).status, 403);
        assert.equal((await app.call("GET", `${PATHS[0]}?grupo=${randomUUID()}`, admin)).status, 403);
        assert.equal((await app.call("GET", `${PATHS[0]}?grupo=${groupId}`)).status, 401);
    });
});

void test("rutas de presupuestos: métodos no admitidos dan 405 con Allow y no hay detalle", async () => {
    await withWorld(async ({ app, ana }) => {
        for (const path of PATHS) {
            for (const method of ["PUT", "PATCH", "DELETE"]) {
                const reply = await app.call(method, path, ana, {});
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.get("allow"), "GET, HEAD, POST");
            }
            assert.equal((await app.call("GET", `${path}/${randomUUID()}`, ana)).status, 404);
        }
    });
});

void test("R6: borrar una categoría con presupuestos asociados da 409 y se puede borrar sin ellos", async () => {
    await withWorld(async ({ app, ana, admin, body }) => {
        const fresh = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Solo para presupuesto" });
        const categoryId = String(fresh.body.id);
        assert.equal((await app.call("POST", PATHS[0], ana, body({ categoryId }))).status, 201);
        const blocked = await app.call("DELETE", `/api/v1/categoriagastos/${categoryId}`, admin);
        assert.equal(blocked.status, 409);
        assert.equal(errorCode(blocked), "conflict");
        const free = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Libre" });
        assert.equal((await app.call("DELETE", `/api/v1/categoriagastos/${String(free.body.id)}`, admin)).status, 204);
    });
});
