import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../src/domain/enums.js";
import { errorCode } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withProjection } from "./support/projection.js";
import { summaryWorld } from "./support/summary-world.js";

const path = (groupId: string, query = "") => `/api/v1/grupos/${groupId}/resumen${query}`;
const FIVE = ["CALCULATED_PENDING", "NOTIFIED", "PAID_UNDER_REVIEW", "VERIFIED_SETTLED", "CANCELLED"];

void test("R10: un hogar sin eventos relevantes da 200 con ceros, los cinco estados y consistency eventual", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await runner.idle();
        const reply = await app.call("GET", path(w.group.id), w.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(reply.body, {
            data: {
                groupId: w.group.id,
                expenses: { count: 0, totalInCents: 0, byCategory: [], byPayer: [] },
                settlements: {
                    pendingCount: 0,
                    pendingInCents: 0,
                    byStatus: FIVE.map((status) => ({ status, count: 0, totalInCents: 0 })),
                },
                consistency: { mode: "eventual", stale: false },
            },
        });
    });
});

void test("R10: la forma incluye totales, categorias y pagadores ordenados y liquidaciones por estado", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 1000);
        await w.spend(w.carla, 500, { categoryId: w.otherCategoryId });
        await w.spend(w.beto, 700);
        const settlement = await w.create(40);
        await w.advance(settlement, SettlementStatus.NOTIFIED);
        await w.create(60);
        await runner.idle();
        const reply = await app.call("GET", path(w.group.id), w.dani);
        assert.equal(reply.status, 200);
        const data = reply.body.data as Body;
        assert.deepEqual(Object.keys(data).sort(), ["consistency", "expenses", "groupId", "settlements"]);
        const expenses = data.expenses as Body;
        assert.equal(expenses.count, 3);
        assert.equal(expenses.totalInCents, 2200);
        assert.deepEqual(expenses.byCategory, [
            { categoryId: w.categoryId, categoryName: "Alimentos", count: 2, totalInCents: 1700 },
            { categoryId: w.otherCategoryId, categoryName: "Renta", count: 1, totalInCents: 500 },
        ]);
        assert.deepEqual(expenses.byPayer, [
            { userId: w.carla.user.id, count: 2, totalInCents: 1500 },
            { userId: w.beto.user.id, count: 1, totalInCents: 700 },
        ]);
        const settlements = data.settlements as Body;
        assert.equal(settlements.pendingCount, 2);
        assert.equal(settlements.pendingInCents, 100);
        assert.deepEqual(
            (settlements.byStatus as Body[]).map((entry) => [entry.status, entry.count, entry.totalInCents]),
            [
                ["CALCULATED_PENDING", 1, 60],
                ["NOTIFIED", 1, 40],
                ["PAID_UNDER_REVIEW", 0, 0],
                ["VERIFIED_SETTLED", 0, 0],
                ["CANCELLED", 0, 0],
            ],
        );
    });
});

void test("R10: la respuesta no lleva ipAddress, descripciones, notas ni secuencias del log", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 1000);
        await runner.idle();
        const reply = await app.call("GET", path(w.group.id), w.ana);
        const text = JSON.stringify(reply.body);
        assert.doesNotMatch(text, /ipAddress|127\.0\.0\.1|privada|description|notes|checkpoint|sequence|before|after/);
    });
});

void test("R10: otros metodos dan 405 con Allow: GET, HEAD y HEAD da 200 sin cuerpo", async () => {
    await withProjection(async (app) => {
        const w = await summaryWorld(app);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.send(method, path(w.group.id), { token: w.ana.token, body: {} });
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD", method);
            await reply.arrayBuffer();
        }
        const head = await app.send("HEAD", path(w.group.id), { token: w.ana.token });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get("cache-control"), "no-store");
        assert.equal((await head.text()).length, 0);
    });
});

void test("R11: from es inclusivo, to exclusivo, respeta offsets y no filtra las liquidaciones", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 4, { date: "2026-11-01T00:00:00.000Z" });
        await w.spend(w.carla, 40, { date: "2026-11-05T00:00:00.000Z" });
        await w.spend(w.carla, 400, { date: "2026-11-09T00:00:00.000Z" });
        await w.create(40);
        await runner.idle();
        const total = async (query: string): Promise<unknown> => {
            const reply = await app.call("GET", path(w.group.id, query), w.ana);
            assert.equal(reply.status, 200, query);
            return ((reply.body.data as Body).expenses as Body).totalInCents;
        };
        assert.equal(await total(""), 444);
        assert.equal(await total("?from=2026-11-05T00:00:00Z"), 440);
        assert.equal(await total("?to=2026-11-09T00:00:00Z"), 44);
        assert.equal(await total("?from=2026-11-05T00:00:00Z&to=2026-11-09T00:00:00Z"), 40);
        assert.equal(await total("?from=2026-11-05T01:00:00%2B01:00&to=2026-11-08T23:00:00-01:00"), 40);
        assert.equal(await total("?from=2026-11-10T00:00:00Z"), 0);
        const filtered = await app.call("GET", path(w.group.id, "?from=2026-11-10T00:00:00Z"), w.ana);
        assert.equal(((filtered.body.data as Body).settlements as Body).pendingCount, 1);
        assert.equal(((filtered.body.data as Body).settlements as Body).pendingInCents, 40);
    });
});

void test("R11: parametros desconocidos, repetidos, fuera de lista o mal formados dan 400 invalid_request con details", async () => {
    await withProjection(async (app) => {
        const w = await summaryWorld(app);
        const bad = [
            "?foo=1",
            "?page=1",
            "?limit=10",
            "?grupo=" + randomUUID(),
            "?from=2026-06-01",
            "?from=2026-06-01T00:00:00",
            "?to=ayer",
            "?from=",
            "?from=2026-06-01T00:00:00Z&from=2026-06-02T00:00:00Z",
            "?to=2026-06-01T00:00:00Z&to=2026-06-02T00:00:00Z",
            "?from=2026-07-01T00:00:00Z&to=2026-06-01T00:00:00Z",
            "?from=2026-07-01T00:00:00Z&to=2026-07-01T00:00:00Z",
        ];
        for (const query of bad) {
            const reply = await app.call("GET", path(w.group.id, query), w.ana);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
            const details = (reply.body.error as { details?: unknown[] }).details;
            assert.ok(Array.isArray(details) && details.length > 0, query);
        }
    });
});

void test("R12: el orden de evaluacion es 401, 403 (rol), 400 y 403/404 de pertenencia", async () => {
    await withProjection(async (app) => {
        const w = await summaryWorld(app);
        assert.equal((await app.call("GET", path(w.group.id, "?foo=1"))).status, 401);
        assert.equal((await app.send("GET", path(w.group.id), { token: "a.b.c" })).status, 401);
        assert.equal((await app.call("GET", path(w.group.id, "?foo=1"), w.ajeno)).status, 400);
        assert.equal((await app.call("GET", path(w.group.id), w.ajeno)).status, 403);
        assert.equal((await app.call("GET", path(randomUUID()), w.ana)).status, 403);
        assert.equal((await app.call("GET", path(randomUUID()), w.adminGlobal)).status, 403);
    });
});
