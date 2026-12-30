import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BASE_EXPENSE_CATEGORIES, OTHERS_CATEGORY_ID } from "../src/domain/expense-category-catalog.js";
import { UTILITIES_CATEGORY_ID } from "../src/domain/expense-category-catalog.js";
import type { ResourceLimits } from "../src/application/resource-limits.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";
import { newRunner } from "./support/projection.js";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import type { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { settlementWorld } from "./support/settlement-http.js";
import type { SettlementWorld } from "./support/settlement-http.js";

const [FOOD, RENT] = BASE_EXPENSE_CATEGORIES;

interface Item {
    id: string;
    name: string;
    base: boolean;
    protected: boolean;
    archived: boolean;
}

interface World extends SettlementWorld {
    app: EntitiesApp;
    path: (suffix?: string, groupId?: string) => string;
    list: (who?: Actor) => Promise<{ data: Item[]; limit: number; used: number }>;
    add: (name: string) => Promise<string>;
    remove: (id: string) => Promise<Reply>;
    spend: (categoryId: string, amountInCents?: number) => Promise<Reply>;
    budget: (categoryId: string, year: number) => Promise<Reply>;
}

async function world(
    run: (w: World) => Promise<void>,
    limits?: Partial<ResourceLimits>,
    onRunner?: (runner: HouseholdProjectionRunner) => void,
): Promise<void> {
    const body = async (app: EntitiesApp): Promise<void> => {
        const base = await settlementWorld(app, 0);
        const path = (suffix = "", groupId = base.group.id): string => `/api/v1/grupos/${groupId}/categorias${suffix}`;
        await run({
            ...base,
            app,
            path,
            list: async (who = base.ana) => {
                const reply = await app.call("GET", path(), who);
                assert.equal(reply.status, 200, JSON.stringify(reply.body));
                return reply.body as unknown as { data: Item[]; limit: number; used: number };
            },
            add: async (name) => {
                const reply = await app.call("POST", path(), base.ana, { name });
                assert.equal(reply.status, 201, JSON.stringify(reply.body));
                return String(reply.body.id);
            },
            remove: (id) => app.call("DELETE", path(`/${id}`), base.ana),
            spend: (categoryId, amountInCents = 1000) =>
                app.call("POST", "/api/v1/gastos", base.ana, {
                    groupId: base.group.id,
                    categoryId,
                    description: "Compra",
                    amountInCents,
                    split: [{ userId: base.ana.user.id, amountInCents }],
                }),
            budget: (categoryId, year) =>
                app.call("POST", "/api/v1/presupuestos", base.ana, {
                    groupId: base.group.id,
                    categoryId,
                    limitAmountInCents: 500,
                    periodStart: `${String(year)}-01-01T00:00:00Z`,
                    periodEnd: `${String(year)}-12-01T00:00:00Z`,
                }),
        });
    };
    if (!onRunner) return withEntities(body, { limits });
    await withEntities(body, (repos) => {
        const runner = newRunner(repos);
        onRunner(runner);
        return { eventBus: new DomainEventBus(), projectionRunner: runner, limits };
    });
}

const details = (reply: Reply): Body => (reply.body.error as { details: Body[] }).details[0];

void test("N101 R1, R2, R3: cualquier miembro ve la lista de hoy; quien no es miembro recibe el 403 uniforme", () =>
    world(async (w) => {
        for (const who of [w.ana, w.beto, w.lector]) {
            const list = await w.list(who);
            assert.deepEqual(
                list.data.map(({ id, name }) => ({ id, name })),
                BASE_EXPENSE_CATEGORIES,
            );
            assert.deepEqual([list.limit, list.used], [15, 7]);
        }
        for (const who of [w.ajeno, w.adminGlobal]) {
            const reply = await w.app.call("GET", w.path(), who);
            const missing = await w.app.call("GET", w.path("", randomUUID()), who);
            assert.deepEqual([reply.status, reply.body], [403, missing.body]);
        }
        assert.equal((await w.app.call("GET", w.path())).status, 401);
    }));

void test("N101 R4, R6: crear, renombrar, quitar y restaurar es solo del administrador y no sale del hogar", () =>
    world(async (w) => {
        const other = await w.app.seedGroup(w.ajeno.user);
        const id = await w.add("Mascotas");
        for (const who of [w.beto, w.lector, w.ajeno, w.adminGlobal, w.lectorGlobal]) {
            const writes: [string, string, unknown][] = [
                ["POST", w.path(), { name: "X" }],
                ["PATCH", w.path(`/${id}`), { name: "X" }],
                ["DELETE", w.path(`/${id}`), undefined],
                ["POST", w.path(`/${id}/restaurar`), undefined],
            ];
            for (const [method, url, body] of writes) {
                assert.equal((await w.app.call(method, url, who, body)).status, 403, `${method} ${url}`);
            }
        }
        const foreign = (suffix: string, method: string, body?: unknown) =>
            w.app.call(method, w.path(suffix, other.id), w.ajeno, body);
        const unknown = await foreign(`/${randomUUID()}`, "PATCH", { name: "X" });
        for (const reply of [await foreign(`/${id}`, "PATCH", { name: "X" }), await foreign(`/${id}`, "DELETE")]) {
            assert.deepEqual([reply.status, reply.body], [404, unknown.body]);
        }
        assert.equal((await foreign(`/${id}/restaurar`, "POST")).status, 404);
        const theirs = await w.app.call("GET", w.path("", other.id), w.ajeno);
        assert.equal((theirs.body.data as Item[]).length, 7);
        assert.equal((await w.list()).data.at(-1)?.name, "Mascotas");
    }));

void test("N101 R5: el id no cambia al renombrar o restaurar y volver al nombre original deshace el cambio", () =>
    world(async (w) => {
        const renamed = await w.app.call("PATCH", w.path(`/${FOOD.id}`), w.ana, { name: "Comida" });
        assert.deepEqual([renamed.status, renamed.body.id, renamed.body.name], [200, FOOD.id, "Comida"]);
        assert.equal((await w.list()).data[0].name, "Comida");
        const undone = await w.app.call("PATCH", w.path(`/${FOOD.id}`), w.ana, { name: FOOD.name });
        assert.equal(undone.status, 200);
        assert.deepEqual(await w.app.repos.ownCategoryRepository.listByScope({ groupId: w.group.id }), []);

        assert.equal((await w.remove(RENT.id)).status, 204);
        assert.equal((await w.remove(RENT.id)).status, 204);
        assert.equal((await w.list()).data[1].archived, true);
        const restored = await w.app.call("POST", w.path(`/${RENT.id}/restaurar`), w.ana);
        assert.deepEqual([restored.status, restored.body.id, restored.body.archived], [200, RENT.id, false]);
        assert.deepEqual(await w.app.repos.ownCategoryRepository.listByScope({ groupId: w.group.id }), []);
    }));

void test("N101 R10: nombre vacío o largo 400; repetido 409 name_taken o name_archived con categoryId", () =>
    world(async (w) => {
        for (const name of ["", "   ", "x".repeat(41)]) {
            const reply = await w.app.call("POST", w.path(), w.ana, { name });
            assert.deepEqual([reply.status, details(reply).field], [400, "name"]);
        }
        const id = await w.add("Educación");
        const taken = await w.app.call("POST", w.path(), w.ana, { name: "EDUCACION" });
        assert.deepEqual([taken.status, details(taken).reason, details(taken).categoryId], [409, "name_taken", id]);
        const base = await w.app.call("PATCH", w.path(`/${id}`), w.ana, { name: "renta" });
        assert.deepEqual([details(base).reason, details(base).categoryId], ["name_taken", RENT.id]);
        await w.spend(id);
        await w.remove(id);
        const archived = await w.app.call("POST", w.path(), w.ana, { name: "educacion" });
        assert.deepEqual([details(archived).reason, details(archived).categoryId], ["name_archived", id]);
        await w.add("Año");
        await w.add("Ano");
    }));

void test("N101 R11, R12: la propia sin uso se borra, la usada y la predeterminada se archivan, Otros no se quita", () =>
    world(async (w) => {
        const unused = await w.add("Sin uso");
        const used = await w.add("Usada");
        const expense = await w.spend(used);
        assert.equal(expense.status, 201);
        assert.equal((await w.remove(unused)).status, 204);
        assert.equal((await w.remove(used)).status, 204);
        assert.equal((await w.remove(FOOD.id)).status, 204);
        const items = new Map((await w.list()).data.map((item) => [item.id, item]));
        assert.equal(items.has(unused), false);
        assert.equal(items.get(used)?.archived, true);
        assert.equal(items.get(FOOD.id)?.archived, true);
        const kept = await w.app.call("GET", `/api/v1/gastos/${String(expense.body.id)}`, w.ana);
        assert.deepEqual([kept.body.categoryId, kept.body.categoryName], [used, "Usada"]);
        const guarded = await w.remove(OTHERS_CATEGORY_ID);
        assert.deepEqual([guarded.status, details(guarded).reason], [409, "category_protected"]);
    }));

void test("N101 R13: con presupuestos vigentes o futuros no se quita; con uno terminado se archiva", () =>
    world(async (w) => {
        const current = await w.add("Con presupuesto");
        const past = await w.add("Con historial");
        assert.equal((await w.budget(current, 2031)).status, 201);
        assert.equal((await w.budget(past, 2020)).status, 201);
        const blocked = await w.remove(current);
        assert.deepEqual(
            [blocked.status, details(blocked).reason, details(blocked).count],
            [409, "category_in_use", 1],
        );
        assert.equal((await w.remove(past)).status, 204);
        assert.equal((await w.list()).data.find((item) => item.id === past)?.archived, true);
    }));

void test("N101 R7: la decimosexta activa se rechaza, archivar libera hueco y restaurar vuelve a contar", () =>
    world(async (w) => {
        for (let index = 1; index <= 8; index += 1) await w.add(`Propia ${String(index)}`);
        assert.equal((await w.list()).used, 15);
        const over = await w.app.call("POST", w.path(), w.ana, { name: "Otra más" });
        assert.deepEqual(
            [over.status, errorCode(over), details(over).resource, details(over).limit],
            [409, "limit_reached", "household_categories", 15],
        );
        await w.remove(FOOD.id);
        await w.add("Otra más");
        const restore = await w.app.call("POST", w.path(`/${FOOD.id}/restaurar`), w.ana);
        assert.deepEqual([restore.status, details(restore).resource], [409, "household_categories"]);
    }));

void test("N101 R7: altas simultáneas no superan el tope", () =>
    world(async (w) => {
        const replies = await Promise.all(
            Array.from({ length: 12 }, (_, index) =>
                w.app.call("POST", w.path(), w.ana, { name: `Paralela ${String(index)}` }),
            ),
        );
        assert.equal(replies.filter((reply) => reply.status === 201).length, 8);
        assert.ok(replies.every((reply) => reply.status === 201 || errorCode(reply) === "limit_reached"));
        assert.equal((await w.list()).used, 15);
    }));

void test("N101 R8, R9: el tope de filas propias cuenta las archivadas y ambos usos salen en los límites", () =>
    world(
        async (w) => {
            const first = await w.add("Una");
            await w.spend(first);
            await w.remove(first);
            await w.add("Dos");
            const over = await w.app.call("POST", w.path(), w.ana, { name: "Tres" });
            assert.deepEqual(
                [over.status, details(over).resource, details(over).limit],
                [409, "household_categories_total", 2],
            );
            const limits = await w.app.call("GET", `/api/v1/grupos/${w.group.id}/limites`, w.beto);
            const resources = (limits.body.resources as Body[]).filter((entry) =>
                String(entry.resource).startsWith("household_categories"),
            );
            assert.deepEqual(resources, [
                { resource: "household_categories", used: 8, limit: 15 },
                { resource: "household_categories_total", used: 2, limit: 2 },
            ]);
        },
        { household_categories_total: 2 },
    ));

void test("N101 R15, R16, R17: gastos, presupuestos y deudas aceptan solo las activas del hogar", () =>
    world(async (w) => {
        const id = await w.add("Mascotas");
        const other = await w.app.seedGroup(w.ajeno.user);
        const theirs = await w.app.call("POST", w.path("", other.id), w.ajeno, { name: "Ajena" });
        const debt = await w.app.call("POST", "/api/v1/deudas-hogar", w.ana, {
            groupId: w.group.id,
            debtorId: w.beto.user.id,
            concept: "Croquetas",
            amountInCents: 100,
            source: { type: "NEW_EXPENSE", categoryId: id, description: "Croquetas", spentInCents: 500 },
        });
        assert.equal(debt.status, 201, JSON.stringify(debt.body));
        const expense = await w.spend(id);
        assert.deepEqual([expense.status, expense.body.categoryName], [201, "Mascotas"]);
        const split = await w.app.call("POST", "/api/v1/gastos/repartir", w.ana, {
            groupId: w.group.id,
            categoryId: id,
            description: "Vacunas",
            amountInCents: 200,
            splitType: "equal",
            participants: [{ userId: w.ana.user.id }, { userId: w.beto.user.id }],
        });
        assert.equal(split.status, 201, JSON.stringify(split.body));
        const budget = await w.budget(id, 2020);
        assert.deepEqual([budget.status, budget.body.categoryId], [201, id]);

        for (const unknown of [randomUUID(), String(theirs.body.id)]) {
            for (const reply of [await w.spend(unknown), await w.budget(unknown, 2031)]) {
                assert.deepEqual([reply.status, details(reply).reason], [422, "unknown_category"]);
            }
        }

        assert.equal((await w.remove(id)).status, 204);
        for (const reply of [await w.spend(id), await w.budget(id, 2031)]) {
            assert.deepEqual(
                [reply.status, details(reply).field, details(reply).reason],
                [422, "categoryId", "category_archived"],
            );
        }
        const expenseUrl = `/api/v1/gastos/${String(expense.body.id)}`;
        const same = await w.app.call("PATCH", expenseUrl, w.ana, { categoryId: id, description: "Editado" });
        assert.deepEqual([same.status, same.body.categoryId], [200, id]);
        const moved = await w.app.call("PATCH", expenseUrl, w.ana, { categoryId: OTHERS_CATEGORY_ID });
        assert.deepEqual([moved.status, moved.body.categoryName], [200, "Otros"]);
        const back = await w.app.call("PATCH", expenseUrl, w.ana, { categoryId: id });
        assert.equal(details(back).reason, "category_archived");

        const filtered = async (path: string, categoryId: string): Promise<Body[]> => {
            const reply = await w.app.call("GET", `${path}?grupo=${w.group.id}&categoria=${categoryId}`, w.ana);
            assert.equal(reply.status, 200);
            return reply.body.data as Body[];
        };
        assert.equal((await filtered("/api/v1/gastos", id)).length, 2);
        assert.deepEqual(
            (await filtered("/api/v1/gastos", OTHERS_CATEGORY_ID)).map((item) => item.categoryId),
            [OTHERS_CATEGORY_ID],
        );
        assert.equal((await filtered("/api/v1/presupuestos", id)).length, 1);
        assert.equal((await filtered("/api/v1/presupuestos", OTHERS_CATEGORY_ID)).length, 0);
    }));

void test("N101 R18, R19: los reportes separan cada propia con su nombre vigente y Servicios sigue siendo servicio", () => {
    let runner: HouseholdProjectionRunner | undefined;
    return world(
        async (w) => {
            const pets = await w.add("Mascotas");
            const gym = await w.add("Gimnasio");
            const utility = await w.app.call("PATCH", w.path(`/${UTILITIES_CATEGORY_ID}`), w.ana, { name: "Luz" });
            assert.equal(utility.status, 200);
            const today = new Date();
            const monthStart = (offset: number): string =>
                new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1, 12)).toISOString();
            const planned = await w.app.call("POST", "/api/v1/presupuestos", w.ana, {
                groupId: w.group.id,
                categoryId: pets,
                limitAmountInCents: 500,
                periodStart: monthStart(0),
                periodEnd: monthStart(1),
            });
            assert.equal(planned.status, 201, JSON.stringify(planned.body));
            for (const [categoryId, cents] of [
                [pets, 900],
                [gym, 300],
                [UTILITIES_CATEGORY_ID, 200],
                [OTHERS_CATEGORY_ID, 100],
            ] as const) {
                const reply = await w.app.call("POST", "/api/v1/gastos", w.ana, {
                    groupId: w.group.id,
                    categoryId,
                    description: "Compra",
                    amountInCents: cents,
                    split: [{ userId: w.beto.user.id, amountInCents: cents }],
                });
                assert.equal(reply.status, 201);
            }
            await w.app.call("PATCH", w.path(`/${pets}`), w.ana, { name: "Peludos" });
            await w.remove(gym);
            const expected = [
                [pets, "Peludos", 900],
                [gym, "Gimnasio", 300],
                [UTILITIES_CATEGORY_ID, "Luz", 200],
                [OTHERS_CATEGORY_ID, "Otros", 100],
            ];
            const rows = (list: unknown, amount: string): unknown[][] =>
                (list as Body[]).map((row) => [row.categoryId, row.categoryName, row[amount]]);

            const report = (name: string) => w.app.call("GET", `/api/v1/reportes/${name}?grupo=${w.group.id}`, w.ana);
            const distribution = await report("distribucion-gastos");
            const data = (distribution.body.data ?? distribution.body) as { household: Body };
            assert.deepEqual(rows(data.household.byCategory, "totalInCents"), expected);

            const versus = await report("gasto-vs-presupuesto");
            const budget = (versus.body.data ?? versus.body) as { rows: Body[]; unbudgeted: Body[] };
            assert.deepEqual(
                budget.rows.map((row) => [row.categoryId, row.categoryName]),
                [[pets, "Peludos"]],
            );
            assert.deepEqual(rows(budget.unbudgeted, "spentInCents"), expected.slice(1));

            const csv = await w.app.send("GET", `/api/v1/reportes/exportar/csv?grupo=${w.group.id}`, {
                token: w.ana.token,
            });
            const text = await csv.text();
            for (const name of ["Peludos", "Gimnasio", "Luz"]) assert.match(text, new RegExp(name));

            assert.ok(runner);
            await runner.idle();
            const summary = await w.app.call("GET", `/api/v1/grupos/${w.group.id}/resumen`, w.ana);
            const expenses = (summary.body.data as { expenses: { byCategory: Body[] } }).expenses;
            assert.deepEqual(rows(expenses.byCategory, "totalInCents"), expected);

            const share = await w.app.call("GET", `/api/v1/grupos/${w.group.id}/mi-parte/detalle`, w.beto);
            const origins = new Map((share.body.data as Body[]).map((line) => [line.categoryId, line.origin]));
            assert.equal(origins.get(UTILITIES_CATEGORY_ID), "UTILITY");
            assert.notEqual(origins.get(pets), "UTILITY");
        },
        undefined,
        (built) => {
            runner = built;
        },
    );
});

void test("N101 R20: el catálogo global queda de solo lectura y no enseña nombres de ningún hogar", () =>
    world(async (w) => {
        await w.add("Mascotas");
        await w.app.call("PATCH", w.path(`/${FOOD.id}`), w.ana, { name: "Comida" });
        for (const who of [w.ana, w.adminGlobal]) {
            const writes: [string, string][] = [
                ["POST", "/api/v1/categoriagastos"],
                ["PATCH", `/api/v1/categoriagastos/${FOOD.id}`],
                ["DELETE", `/api/v1/categoriagastos/${FOOD.id}`],
            ];
            for (const [method, url] of writes) {
                const reply = await w.app.call(method, url, who, { name: "X" });
                assert.equal(reply.status, 405, `${method} ${url}`);
            }
        }
        for (const url of ["/api/v1/categoriagastos", "/api/v1/items"]) {
            const reply = await w.app.call("GET", url, url.endsWith("items") ? undefined : w.ana);
            assert.deepEqual(
                (reply.body.data as Body[]).map((item) => item.name),
                BASE_EXPENSE_CATEGORIES.map((category) => category.name),
            );
        }
    }));
