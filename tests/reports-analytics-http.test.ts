import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const overrides = { now: () => NOW };

const analytics = (w: ReportsHttpWorld, who = w.ana, query = "") => w.get("analitica", who, query);

async function seed(w: ReportsHttpWorld): Promise<void> {
    await w.spend({
        amountInCents: 3000,
        date: new Date("2026-09-10T12:00:00Z"),
        shares: [
            [w.ana, 1000],
            [w.beto, 2000],
        ],
    });
    await w.spend({ amountInCents: 1200, paidBy: w.beto, date: new Date("2026-10-05T12:00:00Z") });
    await w.spend({ amountInCents: 500, date: new Date("2026-11-10T12:00:00Z"), shares: [[w.beto, 500]] });
    await w.owes(w.beto, w.ana, 2500);
}

const withWorld = (run: (w: ReportsHttpWorld, app: EntitiesApp) => Promise<void>) =>
    withEntities(async (app) => run(await reportsHttpWorld(app), app), overrides);

void test("R1/R2/R3: la ventana por defecto son 6 meses, con envelope data, no-store y todos los bloques", () =>
    withWorld(async (w) => {
        await seed(w);
        const reply = await analytics(w);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body), ["data"]);
        const data = reply.body.data as Body;
        assert.deepEqual(Object.keys(data), [
            "groupId",
            "asOf",
            "period",
            "series",
            "summary",
            "trend",
            "members",
            "debts",
        ]);
        assert.equal(data.groupId, w.group.id);
        assert.equal(data.asOf, NOW.toISOString());
        assert.deepEqual(data.period, { from: "2026-06-01T06:00:00.000Z", to: "2026-12-01T06:00:00.000Z" });
        const series = data.series as Body[];
        assert.deepEqual(
            series.map((row) => [row.month, row.totalInCents, row.expenseCount, row.complete]),
            [
                ["2026-06", 0, 0, true],
                ["2026-07", 0, 0, true],
                ["2026-08", 0, 0, true],
                ["2026-09", 3000, 1, true],
                ["2026-10", 1200, 1, true],
                ["2026-11", 500, 1, false],
            ],
        );
        assert.equal(series[3].from, "2026-09-01T06:00:00.000Z");
        assert.equal(series[3].to, "2026-10-01T06:00:00.000Z");
        assert.equal(series[4].changePercent, -60);
        const summary = data.summary as Body;
        assert.equal(summary.totalInCents, 4700);
        assert.equal(summary.expenseCount, 3);
        assert.equal(summary.monthsCounted, 5);
        assert.equal(summary.averageMonthlyInCents, 840);
        assert.equal(summary.medianMonthlyInCents, 0);
        assert.deepEqual(summary.highestMonth, { month: "2026-09", totalInCents: 3000 });
        assert.deepEqual(summary.lowestMonth, { month: "2026-06", totalInCents: 0 });
        assert.deepEqual(summary.expense, {
            averageInCents: 1567,
            p50InCents: 1200,
            p90InCents: 3000,
            maxInCents: 3000,
        });
        assert.equal((data.trend as Body).method, "linear-regression");
        assert.equal((data.trend as Body).points, 5);
        const members = data.members as Body[];
        assert.deepEqual(
            members.map((member) => [member.userId, member.paidInCents, member.owedInCents]),
            [
                [w.ana.user.id, 3500, 1000],
                [w.beto.user.id, 1200, 3700],
                [w.lector.user.id, 0, 0],
            ],
        );
        const debts = data.debts as Body;
        assert.deepEqual(debts.edges, [{ debtorId: w.beto.user.id, creditorId: w.ana.user.id, amountInCents: 2500 }]);
        assert.equal(debts.settled, false);
    }));

void test("R2: mes y rango recortan la ventana y los meses de los extremos del rango no son completos", () =>
    withWorld(async (w) => {
        await seed(w);
        const month = ((await analytics(w, w.ana, "mes=2026-10")).body.data as Body).series as Body[];
        assert.deepEqual(
            month.map((row) => [row.month, row.totalInCents, row.complete]),
            [["2026-10", 1200, true]],
        );
        const bare = ((await analytics(w, w.ana, "mes=9")).body.data as Body).series as Body[];
        assert.deepEqual(
            bare.map((row) => [row.month, row.totalInCents]),
            [["2026-09", 3000]],
        );
        const range = (await analytics(w, w.ana, "from=2026-09-15T00:00:00Z&to=2026-11-15T00:00:00Z")).body
            .data as Body;
        assert.deepEqual(range.period, { from: "2026-09-15T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" });
        assert.deepEqual(
            (range.series as Body[]).map((row) => [row.month, row.totalInCents, row.complete]),
            [
                ["2026-09", 0, false],
                ["2026-10", 1200, true],
                ["2026-11", 500, false],
            ],
        );
    }));

void test("R2: 400 invalid_request con details para cada validacion", () =>
    withWorld(async (w, app) => {
        const bad = [
            "mes=2026-11&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z",
            "from=2026-01-01T00:00:00Z",
            "to=2026-01-01T00:00:00Z",
            "from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z",
            "from=2026-01-01T00:00:00Z&to=2027-01-03T00:00:00Z",
            "mes=13",
            "extra=1",
        ];
        for (const query of bad) {
            const reply = await analytics(w, w.ana, query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request");
            assert.ok(Array.isArray((reply.body.error as Body).details), query);
        }
        assert.equal((await app.call("GET", "/api/v1/reportes/analitica", w.ana)).status, 400);
        assert.equal((await app.call("GET", "/api/v1/reportes/analitica?grupo=nope", w.ana)).status, 400);
    }));

void test("R9: sin token 401 antes de validar; 403 al ajeno exista o no el hogar; tambien al administrador sin hogar", () =>
    withWorld(async (w, app) => {
        for (const path of [
            w.path("analitica", ""),
            "/api/v1/reportes/analitica",
            "/api/v1/reportes/analitica?grupo=nope&x=1",
        ]) {
            const reply = await app.call("GET", path);
            assert.equal(reply.status, 401, path);
            assert.equal(errorCode(reply), "unauthorized");
        }
        assert.equal((await analytics(w, w.ajeno)).status, 403);
        assert.equal((await w.get("analitica", w.ajeno, "", randomUUID())).status, 403);
        assert.equal((await w.get("analitica", w.adminGlobal, "", randomUUID())).status, 403);
        for (const who of [w.ana, w.beto, w.lector]) assert.equal((await analytics(w, who)).status, 200);
        assert.equal((await analytics(w, w.adminGlobal)).status, 403);
    }));

void test("R9: otros metodos dan 405 con Allow: GET, HEAD y HEAD responde 200 sin cuerpo", () =>
    withWorld(async (w, app) => {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, w.path("analitica", ""), w.ana, method === "DELETE" ? undefined : {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
            assert.equal(errorCode(reply), "method_not_allowed");
        }
        const head = await fetch(`${app.baseURL}${w.path("analitica", "")}`, {
            method: "HEAD",
            headers: { authorization: `Bearer ${w.ana.token}` },
        });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
    }));

void test("R10: mas hechos que el tope responde 422 unprocessable_entity", async () => {
    await withEntities(
        async (app) => {
            const w = await reportsHttpWorld(app);
            await w.spend({ amountInCents: 100 });
            assert.equal((await analytics(w)).status, 200);
            await w.spend({ amountInCents: 200 });
            const reply = await analytics(w);
            assert.equal(reply.status, 422);
            assert.equal(errorCode(reply), "unprocessable_entity");
        },
        { ...overrides, reportMaxFacts: 1 },
    );
});

void test("R1: un hogar vacio responde 200 con ceros y deudas saldadas, nunca 404", () =>
    withWorld(async (w) => {
        const reply = await analytics(w);
        assert.equal(reply.status, 200);
        const data = reply.body.data as Body;
        assert.equal((data.summary as Body).totalInCents, 0);
        assert.equal((data.series as Body[]).length, 6);
        assert.equal(((data.debts as Body).nodes as Body[]).length, 3);
        assert.equal((data.debts as Body).settled, true);
    }));
