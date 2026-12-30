import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PERSONAL_BASE_CATEGORIES } from "../src/domain/category-list.js";
import { GroupRole, MovementCategory } from "../src/domain/enums.js";
import type { ResourceLimits } from "../src/application/resource-limits.js";
import { errorCode } from "./support/entities-support.js";
import type { Actor, Body, Reply } from "./support/entities-support.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";
import type { RecurringWorld } from "./support/recurring-payment-http.js";

const CATEGORIES = "/api/v1/categorias";

interface Item {
    id: string;
    name: string;
    base: boolean;
    protected: boolean;
    archived: boolean;
}

interface World extends RecurringWorld {
    wallet: string;
    categories: (who?: Actor) => Promise<{ data: Item[]; limit: number; used: number }>;
    add: (name: string, who?: Actor) => Promise<string>;
    drop: (id: string) => Promise<Reply>;
    movements: string;
    spend: (category: string | undefined, amountInCents?: number) => Promise<Reply>;
}

const world = (run: (w: World) => Promise<void>, limits?: Partial<ResourceLimits>): Promise<void> =>
    withRecurringWorld(
        async (base) => {
            const wallet = await base.account(base.ana);
            await base.fund(base.ana, wallet);
            const movements = `/api/v1/cuentas/${wallet}/movimientos`;
            await run({
                ...base,
                wallet,
                movements,
                categories: async (who = base.ana) => {
                    const reply = await base.app.call("GET", CATEGORIES, who);
                    assert.equal(reply.status, 200, JSON.stringify(reply.body));
                    return reply.body as unknown as { data: Item[]; limit: number; used: number };
                },
                add: async (name, who = base.ana) => {
                    const reply = await base.app.call("POST", CATEGORIES, who, { name });
                    assert.equal(reply.status, 201, JSON.stringify(reply.body));
                    return String(reply.body.id);
                },
                drop: (id) => base.app.call("DELETE", `${CATEGORIES}/${id}`, base.ana),
                spend: (category, amountInCents = 1000) =>
                    base.app.call("POST", movements, base.ana, {
                        type: "EXPENSE",
                        amountInCents,
                        description: "Compra",
                        date: "2026-12-05T18:00:00.000Z",
                        ...(category === undefined ? {} : { category }),
                    }),
            });
        },
        { limits },
    );

const details = (reply: Reply): Body => (reply.body.error as { details: Body[] }).details[0];
const rejected = (reply: Reply): unknown[] => [reply.status, details(reply).field, details(reply).reason];

void test("N101 R1, R3: cada usuario ve la lista de hoy y sus cambios no salen de su cuenta", () =>
    world(async (w) => {
        for (const who of [w.ana, w.lectorGlobal, w.admin]) {
            const list = await w.categories(who);
            assert.deepEqual(
                list.data.map(({ id, name }) => ({ id, name })),
                PERSONAL_BASE_CATEGORIES.map(({ id, name }) => ({ id, name })),
            );
            assert.deepEqual([list.limit, list.used], [15, 6]);
        }
        await w.add("Mascotas");
        assert.equal((await w.categories(w.beto)).data.length, 6);
        assert.equal((await w.app.call("GET", CATEGORIES)).status, 401);
    }));

void test("N101 R4, R5, R6: crear, renombrar, quitar y restaurar; el lector no escribe y lo ajeno no existe", () =>
    world(async (w) => {
        const id = await w.add("Mascotas");
        const one = `${CATEGORIES}/${id}`;
        const writes: [string, string, unknown][] = [
            ["POST", CATEGORIES, { name: "X" }],
            ["PATCH", one, { name: "X" }],
            ["DELETE", one, undefined],
            ["POST", `${one}/restaurar`, undefined],
        ];
        for (const [method, url, body] of writes) {
            assert.equal((await w.app.call(method, url, w.lectorGlobal, body)).status, 403, `${method} ${url}`);
        }
        const unknown = await w.app.call("PATCH", `${CATEGORIES}/${randomUUID()}`, w.beto, { name: "X" });
        const theirs = await w.app.call("PATCH", one, w.beto, { name: "X" });
        assert.deepEqual([theirs.status, theirs.body], [404, unknown.body]);
        assert.equal((await w.app.call("DELETE", one, w.beto)).status, 404);
        assert.equal((await w.app.call("POST", `${one}/restaurar`, w.admin)).status, 404);

        const rent = `${CATEGORIES}/${MovementCategory.RENT}`;
        const renamed = await w.app.call("PATCH", rent, w.ana, { name: "Alquiler" });
        assert.deepEqual([renamed.status, renamed.body.id, renamed.body.name], [200, "RENT", "Alquiler"]);
        assert.equal((await w.app.call("PATCH", rent, w.ana, { name: "Renta" })).status, 200);
        assert.deepEqual(
            (await w.app.repos.ownCategoryRepository.listByScope({ userId: w.ana.user.id })).map((row) => row.id),
            [id],
        );
        assert.equal((await w.drop("RENT")).status, 204);
        assert.equal((await w.categories()).data[1].archived, true);
        const restored = await w.app.call("POST", `${rent}/restaurar`, w.ana);
        assert.deepEqual([restored.status, restored.body.id, restored.body.archived], [200, "RENT", false]);
    }));

void test("N101 R7: la decimosexta activa se rechaza, también con altas simultáneas", () =>
    world(async (w) => {
        const replies = await Promise.all(
            Array.from({ length: 13 }, (_, index) =>
                w.app.call("POST", CATEGORIES, w.ana, { name: `Paralela ${String(index)}` }),
            ),
        );
        assert.equal(replies.filter((reply) => reply.status === 201).length, 9);
        const over = replies.find((reply) => reply.status !== 201);
        assert.ok(over);
        assert.deepEqual(
            [over.status, errorCode(over), details(over).resource, details(over).limit],
            [409, "limit_reached", "personal_categories", 15],
        );
        assert.equal((await w.categories()).used, 15);
        await w.drop("RENT");
        await w.add("Otra más");
        const restore = await w.app.call("POST", `${CATEGORIES}/RENT/restaurar`, w.ana);
        assert.deepEqual([restore.status, details(restore).resource], [409, "personal_categories"]);
    }));

void test("N101 R8, R9: el tope de filas propias cuenta las archivadas y ambos usos salen en /limites", () =>
    world(
        async (w) => {
            const first = await w.add("Una");
            assert.equal((await w.spend(first)).status, 201);
            await w.drop(first);
            await w.add("Dos");
            const over = await w.app.call("POST", CATEGORIES, w.ana, { name: "Tres" });
            assert.deepEqual(
                [over.status, details(over).resource, details(over).limit],
                [409, "personal_categories_total", 2],
            );
            const limits = await w.app.call("GET", "/api/v1/limites", w.ana);
            assert.deepEqual(
                (limits.body.resources as Body[]).filter((entry) =>
                    String(entry.resource).startsWith("personal_categories"),
                ),
                [
                    { resource: "personal_categories", used: 7, limit: 15 },
                    { resource: "personal_categories_total", used: 2, limit: 2 },
                ],
            );
        },
        { personal_categories_total: 2 },
    ));

void test("N101 R10, R11, R12: nombres únicos, borrar o archivar sin tocar registros y Otro protegido", () =>
    world(async (w) => {
        const id = await w.add("Educación");
        const taken = await w.app.call("POST", CATEGORIES, w.ana, { name: "EDUCACION" });
        assert.deepEqual([taken.status, details(taken).reason, details(taken).categoryId], [409, "name_taken", id]);
        const base = await w.app.call("POST", CATEGORIES, w.ana, { name: "supermercado" });
        assert.equal(details(base).categoryId, "GROCERIES");
        const unused = await w.add("Sin uso");
        const used = await w.spend(id);
        assert.equal(used.status, 201);
        assert.equal((await w.drop(unused)).status, 204);
        assert.equal((await w.drop(id)).status, 204);
        const items = new Map((await w.categories()).data.map((item) => [item.id, item]));
        assert.equal(items.has(unused), false);
        assert.equal(items.get(id)?.archived, true);
        const kept = await w.app.call("GET", `${w.movements}/${String(used.body.id)}`, w.ana);
        assert.equal(kept.body.category, id);
        const again = await w.app.call("POST", CATEGORIES, w.ana, { name: "educacion" });
        assert.deepEqual([details(again).reason, details(again).categoryId], ["name_archived", id]);
        const other = await w.drop("OTHER");
        assert.deepEqual([other.status, details(other).reason], [409, "category_protected"]);
    }));

void test("N101 R13: con un pago recurrente no se quita; al cambiarle la categoría sí", () =>
    world(async (w) => {
        const id = await w.add("Gimnasio");
        const payment = await w.payment(w.ana, paymentBody(w.wallet, { category: id }));
        const base = await w.payment(w.ana, paymentBody(w.wallet, { name: "Luz", category: "UTILITIES" }));
        for (const [category, count] of [
            [id, 1],
            [String(base.category), 1],
        ] as const) {
            const blocked = await w.drop(category);
            assert.deepEqual(
                [blocked.status, details(blocked).reason, details(blocked).count],
                [409, "category_in_use", count],
            );
        }
        const moved = await w.put(w.ana, String(payment.id), paymentBody(w.wallet, { category: "OTHER" }));
        assert.equal(moved.status, 200);
        assert.equal((await w.drop(id)).status, 204);
    }));

void test("N101 R14, R16: movimientos, recurrentes y deudas aceptan solo las activas propias", () =>
    world(async (w) => {
        const id = await w.add("Mascotas");
        const theirs = await w.add("Ajena", w.beto);
        const spent = await w.spend(id.toUpperCase());
        assert.deepEqual([spent.status, spent.body.category], [201, id]);
        const contact = await w.app.call("POST", "/api/v1/contactos", w.ana, { name: "Luis" });
        const debt = (category: string) =>
            w.app.call("POST", "/api/v1/deudas-personales", w.ana, {
                contactId: contact.body.id,
                concept: "Croquetas",
                amountInCents: 100,
                source: {
                    type: "NEW_EXPENSE",
                    accountId: w.wallet,
                    spentInCents: 500,
                    category,
                    description: "Croquetas",
                },
            });
        assert.equal((await debt(id)).status, 201);

        const payment = await w.payment(w.ana, paymentBody(w.wallet, { category: id }));
        assert.equal(payment.category, id);
        const edit = (movementId: unknown, category: string) =>
            w.app.call("PUT", `${w.movements}/${String(movementId)}`, w.ana, {
                type: "EXPENSE",
                accountId: w.wallet,
                amountInCents: 700,
                description: "Editado",
                date: "2026-12-05T18:00:00.000Z",
                category,
            });
        for (const unknown of [randomUUID(), theirs]) {
            for (const reply of [
                await w.spend(unknown),
                await edit(spent.body.id, unknown),
                await w.create(w.ana, paymentBody(w.wallet, { category: unknown })),
                await w.put(w.ana, String(payment.id), paymentBody(w.wallet, { category: unknown })),
                await debt(unknown),
            ]) {
                assert.deepEqual(rejected(reply), [422, "category", "unknown_category"]);
            }
        }
        const invalid = await w.spend("MASCOTAS");
        assert.deepEqual([invalid.status, details(invalid).field], [400, "category"]);

        const confirmed = await w.confirm(w.ana, String(payment.id), { occurrenceDate: "2026-12-12" });
        assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
        assert.equal((confirmed.body.movement as Body).category, id);

        assert.equal((await w.remove(w.ana, String(payment.id))).status, 204);
        assert.equal((await w.drop(id)).status, 204);
        for (const reply of [
            await w.spend(id),
            await w.create(w.ana, paymentBody(w.wallet, { category: id })),
            await debt(id),
        ]) {
            assert.deepEqual(rejected(reply), [422, "category", "category_archived"]);
        }
        const kept = await edit(spent.body.id, id);
        assert.deepEqual([kept.status, kept.body.category], [200, id]);
        const moved = await edit(spent.body.id, "OTHER");
        assert.equal(moved.status, 200);
        assert.deepEqual(rejected(await edit(spent.body.id, id)), [422, "category", "category_archived"]);
    }));

void test("N101 R17, R18, R19: filtros, totales y reportes separan cada propia con su nombre vigente", () =>
    world(async (w) => {
        const id = await w.add("Mascotas");
        await w.spend(id, 900);
        await w.spend("OTHER", 200);
        await w.spend(undefined, 100);
        await w.spend("RENT", 50);
        await w.payment(w.ana, paymentBody(w.wallet, { category: id }));
        await w.app.call("PATCH", `${CATEGORIES}/${id}`, w.ana, { name: "Peludos" });
        await w.app.call("PATCH", `${CATEGORIES}/OTHER`, w.ana, { name: "Varios" });

        const amounts = async (url: string): Promise<unknown[]> => {
            const reply = await w.app.call("GET", url, w.ana);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            return (reply.body.data as Body[]).map((row) => row.amountInCents);
        };
        for (const base of [w.movements, "/api/v1/movimientos"]) {
            assert.deepEqual(await amounts(`${base}?category=${id}`), [900]);
            assert.deepEqual(await amounts(`${base}?category=OTHER`), [200]);
            const totals = await w.app.call("GET", `${base}?category=${id}&includeTotals=true`, w.ana);
            assert.equal((totals.body.totals as Body).expenseInCents, 900);
        }
        assert.equal(((await w.list(w.ana, `category=${id}`)).body.data as Body[]).length, 1);
        assert.equal(((await w.list(w.ana, "category=OTHER")).body.data as Body[]).length, 0);

        const rows = (list: unknown): unknown[][] =>
            (list as Body[]).map((row) => [row.category, row.categoryName, row.totalInCents]);
        const expected = [
            [id, "Peludos", 900],
            ["OTHER", "Varios", 300],
            ["RENT", "Renta", 50],
        ];
        const monthly = await w.app.call("GET", "/api/v1/reportes/mensual?mes=2026-12", w.ana);
        assert.deepEqual(rows((monthly.body.data as Body).byCategory), expected);

        const home = await w.app.seedGroup(w.ana.user, [[w.beto.user, GroupRole.MEMBER]]);
        const distribution = await w.app.call(
            "GET",
            `/api/v1/reportes/distribucion-gastos?grupo=${home.id}&from=2026-12-01T00:00:00Z&to=2026-12-31T00:00:00Z`,
            w.ana,
        );
        const data = (distribution.body.data ?? distribution.body) as { personal: Body };
        assert.deepEqual(rows(data.personal.byCategory), expected);
    }));
