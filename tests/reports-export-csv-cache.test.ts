import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor, Body } from "./support/entities-support.js";
import { csvFacts, csvTable, readCsv } from "./support/csv-reader.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";
import { joinByInvitation } from "./support/invitations.js";

const OPTIONS = { redis: true, withOutcomes: true } as const;
const MONTH = "mes=2026-11";

async function summary(w: ReportsHttpWorld, who: Actor) {
    const reply = await w.download("csv", who, MONTH);
    assert.equal(reply.status, 200);
    const rows = readCsv(reply.bytes);
    const facts = csvFacts(rows);
    return {
        rows,
        total: Math.round(Number(facts.get("Gasto total")) * 100),
        count: Number(facts.get("Número de gastos")),
        facts,
    };
}

function expenseBody(w: ReportsHttpWorld, payer: Actor, amount: number): Body {
    return {
        groupId: w.group.id,
        categoryId: w.categoryId,
        description: "Compra",
        amountInCents: amount,
        date: "2026-11-05T12:00:00Z",
        split: [{ userId: payer.user.id, amountInCents: amount }],
    };
}

void test("R10: crear, editar y borrar un gasto se refleja en el siguiente CSV", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        assert.equal((await summary(w, w.ana)).total, 0);
        assert.equal((await summary(w, w.ana)).total, 0);
        const created = await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 1000));
        assert.equal(created.status, 201);
        const id = String(created.body.id);
        assert.deepEqual(await summary(w, w.ana).then(({ total, count }) => [total, count]), [1000, 1]);
        await summary(w, w.ana);
        const edited = await app.call("PATCH", `/api/v1/gastos/${id}`, w.ana, {
            amountInCents: 1500,
            split: [{ userId: w.ana.user.id, amountInCents: 1500 }],
        });
        assert.equal(edited.status, 200);
        assert.equal((await summary(w, w.ana)).total, 1500);
        await summary(w, w.ana);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, w.ana)).status, 204);
        assert.deepEqual(await summary(w, w.ana).then(({ total, count }) => [total, count]), [0, 0]);
    }));

void test("R10: un presupuesto nuevo y el alta y baja de un miembro se reflejan en el siguiente CSV", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const limit = async (): Promise<number> =>
            Math.round(Number((await summary(w, w.ana)).facts.get("Presupuesto: límite")) * 100);
        assert.equal(await limit(), 0);
        await limit();
        const budget = await app.call("POST", "/api/v1/presupuestos", w.ana, {
            groupId: w.group.id,
            categoryId: w.categoryId,
            limitAmountInCents: 4200,
            periodStart: "2026-11-01T06:00:00Z",
            periodEnd: "2026-12-01T06:00:00Z",
        });
        assert.equal(budget.status, 201, JSON.stringify(budget.body));
        assert.equal(await limit(), 4200);

        const newcomer = await app.actor();
        const members = async (): Promise<number> => csvTable((await summary(w, w.ana)).rows, "Miembro").length;
        assert.equal(await members(), 3);
        await members();
        await joinByInvitation(
            (path, body) => app.call("POST", path, w.ana, body),
            (path, body) => app.call("POST", path, newcomer, body),
            w.group.id,
        );
        assert.equal(await members(), 4);
        await members();
        const removed = await app.call(
            "DELETE",
            `/api/v1/grupohogares/${w.group.id}/miembros/${newcomer.user.id}`,
            w.ana,
        );
        assert.equal(removed.status, 204);
        assert.equal(await members(), 3);
    }));

void test("R10: sin cache o con la cache caida el CSV se genera sin error", async () => {
    await withCachedApp({ withOutcomes: true, config: { enabled: false } }, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        assert.equal((await summary(w, w.ana)).total, 900);
    });
    await withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        await summary(w, w.ana);
        if (!app.redis) throw new Error("redis double expected");
        app.redis.failure = new Error("redis exploded");
        assert.equal((await summary(w, w.ana)).total, 900);
    });
});

void test("R10: el CSV no se guarda en la cache: solo entradas de datos de los reportes", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        await summary(w, w.ana);
        const stored = app.redis ? [...app.redis.entries.entries()] : [];
        assert.ok(stored.length > 0);
        for (const [key, entry] of stored) {
            assert.ok(key.includes("rep:") || key.includes("cache:epoch"), key);
            assert.ok(!entry.value.startsWith("﻿"), key);
            assert.ok(!entry.value.includes("\r\n"), key);
        }
        assert.equal(
            stored.some(([key]) => /csv|export/i.test(key)),
            false,
        );
    }));
