import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import { withMyShareWorld } from "./support/my-share-http.js";

const MISSING = "99999999-9999-4999-8999-999999999999";

const EXPENSE_KEYS = [
    "id",
    "folio",
    "groupId",
    "paidBy",
    "categoryId",
    "categoryName",
    "shoppingListId",
    "description",
    "notes",
    "amountInCents",
    "date",
    "createdAt",
    "updatedAt",
    "participations",
    "debts",
];

void test("R8: POST /gastos with shoppingListId answers 201 and the DTO has the exact keys including the link", async () => {
    await withMyShareWorld(async (w) => {
        const list = await w.shoppingList();
        const created = await w.expense(w.ana, [[w.beto, 500]], { shoppingListId: list });
        assert.deepEqual(Object.keys(created), EXPENSE_KEYS);
        assert.equal(created.shoppingListId, list);

        const plain = await w.expense(w.ana, [[w.beto, 500]]);
        assert.equal(plain.shoppingListId, null);

        const detail = await w.app.call("GET", `/api/v1/gastos/${String(created.id)}`, w.beto);
        assert.equal(detail.body.shoppingListId, list);
        const listing = await w.app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.beto);
        assert.deepEqual(
            rows(listing.body)
                .map((item) => item.shoppingListId)
                .sort(),
            [list, null].sort(),
        );
    });
});

void test("R8: PATCH /gastos links, keeps the link when absent, unlinks with null and leaves balances untouched", async () => {
    await withMyShareWorld(async (w) => {
        const list = await w.shoppingList();
        const created = await w.expense(w.ana, [[w.beto, 500]]);
        const path = `/api/v1/gastos/${String(created.id)}`;
        const before = await w.nets();

        const linked = await w.app.call("PATCH", path, w.ana, { shoppingListId: list });
        assert.equal(linked.status, 200);
        assert.equal(linked.body.shoppingListId, list);
        const renamed = await w.app.call("PATCH", path, w.ana, { description: "Otra" });
        assert.equal(renamed.body.shoppingListId, list);
        const unlinked = await w.app.call("PATCH", path, w.ana, { shoppingListId: null });
        assert.equal(unlinked.status, 200);
        assert.equal(unlinked.body.shoppingListId, null);
        assert.deepEqual([...(await w.nets())], [...before]);
    });
});

void test("R18: an unknown or foreign list is 422 with the same message and writes nothing", async () => {
    await withMyShareWorld(async (w, app) => {
        const foreignGroup = await app.seedGroup(w.ajeno.user);
        const foreignList = await w.shoppingList(w.ajeno, "Ajena", foreignGroup.id);
        const created = await w.expense(w.ana, [[w.beto, 500]]);
        const body = {
            groupId: w.group.id,
            categoryId: w.categoryId,
            description: "Gasto",
            amountInCents: 500,
            split: [{ userId: w.beto.user.id, amountInCents: 500 }],
        };
        const countBefore = (await app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.ana)).body.total;
        const bodies = new Set<string>();
        for (const shoppingListId of [MISSING, foreignList]) {
            const reply = await app.call("POST", "/api/v1/gastos", w.ana, { ...body, shoppingListId });
            assert.equal(reply.status, 422);
            const patch = await app.call("PATCH", `/api/v1/gastos/${String(created.id)}`, w.ana, { shoppingListId });
            assert.equal(patch.status, 422);
            bodies.add(JSON.stringify([reply.body, patch.body]));
        }
        assert.equal(bodies.size, 1, "mismo cuerpo para lista inexistente y de otro hogar");
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.ana)).body.total, countBefore);
        assert.equal((await app.call("GET", `/api/v1/gastos/${String(created.id)}`, w.ana)).body.shoppingListId, null);
    });
});

void test("R8, R18: a malformed shoppingListId or a wrong type is 400", async () => {
    await withMyShareWorld(async (w) => {
        const created = await w.expense(w.ana, [[w.beto, 500]]);
        for (const value of ["no-uuid", 5, ""]) {
            const patch = await w.app.call("PATCH", `/api/v1/gastos/${String(created.id)}`, w.ana, {
                shoppingListId: value,
            });
            assert.equal(patch.status, 400, JSON.stringify(value));
        }
        const post = await w.app.call("POST", "/api/v1/gastos", w.ana, {
            groupId: w.group.id,
            categoryId: w.categoryId,
            description: "Gasto",
            amountInCents: 500,
            split: [{ userId: w.beto.user.id, amountInCents: 500 }],
            shoppingListId: null,
        });
        assert.equal(post.status, 400);
    });
});

void test("R9: NEW_EXPENSE of a household debt links the created expense to the list", async () => {
    await withMyShareWorld(async (w) => {
        const list = await w.shoppingList();
        const reply = await w.app.call("POST", "/api/v1/deudas-hogar", w.beto, {
            groupId: w.group.id,
            debtorId: w.carla.user.id,
            concept: "Despensa de la lista",
            amountInCents: 1_000,
            source: {
                type: "NEW_EXPENSE",
                categoryId: w.categoryId,
                shoppingListId: list,
                description: "Despensa",
                spentInCents: 3_000,
            },
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        const expenseId = String(reply.body.expenseId);
        const expense = await w.app.call("GET", `/api/v1/gastos/${expenseId}`, w.beto);
        assert.equal(expense.body.shoppingListId, list);
    });
});

void test("R9, R18: an unknown list in NEW_EXPENSE is 422, creates no debt and moves no balance", async () => {
    await withMyShareWorld(async (w) => {
        const before = await w.nets();
        const reply = await w.app.call("POST", "/api/v1/deudas-hogar", w.beto, {
            groupId: w.group.id,
            debtorId: w.carla.user.id,
            concept: "Despensa",
            amountInCents: 1_000,
            source: {
                type: "NEW_EXPENSE",
                categoryId: w.categoryId,
                shoppingListId: MISSING,
                description: "Despensa",
                spentInCents: 3_000,
            },
        });
        assert.equal(reply.status, 422);
        const debts = await w.app.call("GET", `/api/v1/deudas-hogar?grupo=${w.group.id}`, w.ana);
        assert.equal(debts.body.total, 0);
        assert.equal((await w.app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.ana)).body.total, 0);
        assert.deepEqual([...(await w.nets())], [...before]);
    });
});
