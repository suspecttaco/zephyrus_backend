import { test } from "node:test";
import assert from "node:assert/strict";
import { withMyShareWorld } from "./support/my-share-http.js";
import type { MyShareWorld } from "./support/my-share-http.js";
import { rows } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";

const NOW = new Date("2026-12-05T18:00:00.000Z");
const MISSING = "99999999-9999-4999-8999-999999999999";

const call = (w: MyShareWorld, method: string, path: string, who?: Actor, body?: unknown) =>
    w.app.call(method, path, who, body);

void test("R1: 200 with exactly the summary keys, ISO generatedAt from the injected clock and reconciled=true", async () => {
    await withMyShareWorld(
        async (w) => {
            await w.designScenario();
            const reply = await w.summary(w.ana);
            assert.equal(reply.status, 200);
            assert.deepEqual(Object.keys(reply.body), ["data"]);
            const data = reply.body.data as Record<string, unknown>;
            assert.deepEqual(Object.keys(data), [
                "groupId",
                "userId",
                "netInCents",
                "iOweInCents",
                "owedToMeInCents",
                "counterparties",
                "byOrigin",
                "pendingPayments",
                "reconciled",
                "generatedAt",
            ]);
            assert.equal(data.generatedAt, NOW.toISOString());
            assert.equal(data.netInCents, 4_000);
            assert.equal(data.reconciled, true);
            assert.equal(data.userId, w.ana.user.id);
            assert.equal((data.byOrigin as unknown[]).length, 6);
            const plan = rows((await call(w, "GET", `/api/v1/grupos/${w.group.id}/deudas`, w.ana)).body);
            assert.deepEqual(
                data.pendingPayments,
                plan
                    .filter((payment) => payment.creditorId === w.ana.user.id || payment.debtorId === w.ana.user.id)
                    .map((payment) => ({
                        ...payment,
                        role: payment.creditorId === w.ana.user.id ? "creditor" : "debtor",
                    })),
            );
            assert.equal((data.pendingPayments as unknown[]).length > 0, true);
        },
        { now: () => NOW },
    );
});

void test("R5, R6, R17: the detail is a paginated envelope with the line keys and defaults page 1", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const reply = await w.detail(w.ana);
        assert.equal(reply.status, 200);
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total], [1, 20, 7]);
        const [first] = rows(reply.body);
        assert.deepEqual(Object.keys(first), [
            "type",
            "origin",
            "refId",
            "counterpartyUserId",
            "direction",
            "amountInCents",
            "description",
            "date",
            "status",
            "categoryId",
            "shoppingListId",
            "shoppingListName",
        ]);
        const paged = await w.detail(w.ana, "page=2&limit=3");
        assert.deepEqual([paged.body.page, paged.body.limit, paged.body.total, rows(paged.body).length], [2, 3, 7, 3]);
        const filtered = await w.detail(w.ana, "origin=SHOPPING_LIST");
        assert.equal(filtered.body.total, 1);
        assert.equal(rows(filtered.body)[0].shoppingListName, "Despensa semanal");
    });
});

void test("R14, R1: invalid or unknown parameters are 400, the detail validates before authorizing", async () => {
    await withMyShareWorld(async (w) => {
        assert.equal((await call(w, "GET", `${w.path()}?x=1`, w.ana)).status, 400);
        assert.equal((await call(w, "GET", `${w.path()}?page=1`, w.ana)).status, 400);
        assert.equal((await w.detail(w.ana, "origin=NOPE")).status, 400);
        assert.equal((await w.detail(w.ana, "from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z")).status, 400);
        assert.equal((await w.detail(w.ana, "userId=x")).status, 400);
        assert.equal((await w.detail(w.ajeno, "origin=NOPE")).status, 400);
        assert.equal((await w.detail(w.ajeno, "origin=PAYMENT")).status, 403);
    });
});

void test("R13: 401 without a session, 403 for a stranger and for a global admin who is not a member", async () => {
    await withMyShareWorld(async (w) => {
        for (const reply of [await w.summary(undefined), await w.detail(undefined)]) assert.equal(reply.status, 401);
        const forbidden = await call(w, "GET", `/api/v1/grupos/${w.group.id}/balances`, w.ajeno);
        assert.equal(forbidden.status, 403);
        for (const reply of [await w.summary(w.ajeno), await w.detail(w.ajeno), await w.summary(w.admin)]) {
            assert.equal(reply.status, 403);
            assert.deepEqual(reply.body, forbidden.body);
        }
        assert.equal((await w.detail(w.admin)).status, 403);
    });
});

void test("R13: the reader and a regular member read their own share", async () => {
    await withMyShareWorld(async (w) => {
        assert.equal((await w.summary(w.lector)).status, 200);
        assert.equal((await w.detail(w.lector)).status, 200);
        assert.equal((await w.summary(w.dora)).status, 200);
    });
});

void test("R13: unknown, malformed or deleted households: 403 for strangers and admins who do not belong, 404 for members", async () => {
    await withMyShareWorld(async (w) => {
        assert.equal((await w.summary(w.ajeno, MISSING)).status, 403);
        assert.equal((await w.summary(w.ajeno, "no-es-uuid")).status, 403);
        assert.equal((await w.summary(w.admin, MISSING)).status, 403);
        assert.equal((await w.detail(w.admin, "", "no-es-uuid")).status, 403);
        assert.equal((await call(w, "DELETE", `/api/v1/grupohogares/${w.group.id}`, w.ana)).status, 204);
        assert.equal((await w.summary(w.beto)).status, 404);
        assert.equal((await w.detail(w.beto)).status, 404);
    });
});

void test("R13: other methods answer 405 with Allow: GET, HEAD on both routes", async () => {
    await withMyShareWorld(async (w) => {
        for (const path of [w.path(), w.path("/detalle")]) {
            for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const reply = await call(w, method, path, w.ana, {});
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.get("allow"), "GET, HEAD");
            }
        }
    });
});

void test("R16: both routes answer Cache-Control: no-store", async () => {
    await withMyShareWorld(async (w) => {
        for (const reply of [await w.summary(w.ana), await w.detail(w.ana)]) {
            assert.equal(reply.headers.get("cache-control"), "no-store");
        }
    });
});
