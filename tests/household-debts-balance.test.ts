import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";

const OPTIONS = { redis: true, withOutcomes: true } as const;

const household = async (w: ReportsHttpWorld, who = w.ana): Promise<Body> => {
    const reply = await w.get("balance", who);
    assert.equal(reply.status, 200);
    return (reply.body.data as Body).household as Body;
};

void test("R12/R13: el balance del hogar suma deudas abiertas y en disputa sin identificar a las partes", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const report = async (who: typeof w.ana) => {
            const reply = await app.call("GET", `/api/v1/reportes/balance?grupo=${w.group.id}&mes=11`, who);
            assert.equal(reply.status, 200);
            return (reply.body.data as Body).household as Body;
        };
        assert.deepEqual(
            [(await report(w.dora)).openDebtsInCents, (await report(w.dora)).disputedDebtsInCents],
            [0, 0],
        );
        const first = String((await w.debt()).id);
        const second = String(
            (await w.debt(w.beto, w.newExpenseBody({ amountInCents: 1_000, debtorId: w.dora.user.id }))).id,
        );
        assert.equal((await report(w.lector)).openDebtsInCents, 4_000);
        await w.dispute(w.carla, first);
        const disputed = await report(w.dora);
        assert.deepEqual([disputed.openDebtsInCents, disputed.disputedDebtsInCents], [4_000, 3_000]);
        assert.doesNotMatch(JSON.stringify(disputed), new RegExp(first));
        await w.resolve(w.beto, first, "KEEP");
        await w.collect(w.beto, first, 500);
        const collected = await report(w.ana);
        assert.deepEqual([collected.openDebtsInCents, collected.disputedDebtsInCents], [3_500, 0]);
        await w.cancel(w.beto, second);
        assert.equal((await report(w.ana)).openDebtsInCents, 2_500);
        await w.collect(w.beto, first, 2_500);
        assert.equal((await report(w.ana)).openDebtsInCents, 0);
    });
});

void test("R13: el gasto de origen cuenta integro para su pagador en el reporte de distribucion y no se atribuye a la deuda", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt();
        await w.cancel(w.beto, String(debt.id));
        const reply = await app.call("GET", `/api/v1/reportes/distribucion-gastos?grupo=${w.group.id}`, w.ana);
        assert.equal(reply.status, 200);
        const data = (reply.body.data as Body).household as Body;
        assert.equal(data.totalInCents, 9_000);
        const people = data.byPerson as { userId: string; paidInCents: number; owedInCents: number }[];
        const payer = people.find((entry) => entry.userId === w.beto.user.id);
        assert.deepEqual([payer?.paidInCents, payer?.owedInCents], [9_000, 9_000]);
        assert.equal(people.find((entry) => entry.userId === w.carla.user.id)?.owedInCents ?? 0, 0);
    });
});

void test("R12: /balances y /deudas reflejan la deuda neteada con el resto de deudas del par y se revierten al cobrar", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = String(
            (await w.debt(w.beto, w.newExpenseBody({ amountInCents: 300 }, { spentInCents: 1_000 }))).id,
        );
        const registered = await w.app.call("POST", "/api/v1/gastos", w.carla, {
            groupId: w.group.id,
            categoryId: w.categoryId,
            description: "inverso",
            amountInCents: 100,
            split: [{ userId: w.beto.user.id, amountInCents: 100 }],
        });
        assert.equal(registered.status, 201);
        const settleLines = async () => {
            const reply = await w.app.call("GET", `/api/v1/grupos/${w.group.id}/deudas`, w.dora);
            assert.equal(reply.status, 200);
            return (reply.body.data as Body[]).map((row) => [row.debtorId, row.creditorId, row.amountInCents]);
        };
        assert.deepEqual(await settleLines(), [[w.carla.user.id, w.beto.user.id, 200]]);
        await w.collect(w.beto, debt, 200);
        assert.deepEqual(await settleLines(), []);
    });
});

void test("R12: el cache de reportes se invalida al crear, disputar, cobrar y anular, y la lectura siguiente no es la obsoleta", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const xcache = async () => (await w.get("balance", w.ana)).headers.get("x-cache");
        const warm = async () => {
            await xcache();
            assert.equal(await xcache(), "HIT");
        };
        const debts = (path: string, who: typeof w.ana, body?: unknown, method = "POST") =>
            app.call(method, `/api/v1/deudas-hogar${path}`, who, body);
        await warm();
        const created = await debts("", w.ana, {
            groupId: w.group.id,
            debtorId: w.beto.user.id,
            concept: "x",
            amountInCents: 1_000,
            source: { type: "NEW_EXPENSE", categoryId: w.categoryId, description: "x", spentInCents: 1_000 },
        });
        assert.equal(created.status, 201);
        const id = String(created.body.id);
        assert.equal(await xcache(), "MISS");
        assert.equal((await household(w)).openDebtsInCents, 1_000);

        await warm();
        assert.equal((await debts(`/${id}/disputar`, w.beto, { reason: "no" })).status, 200);
        assert.equal(await xcache(), "MISS");
        assert.equal((await household(w)).disputedDebtsInCents, 1_000);

        await warm();
        assert.equal((await debts(`/${id}/resolver-disputa`, w.ana, { action: "KEEP" })).status, 200);
        assert.equal(await xcache(), "MISS");
        assert.equal((await household(w)).disputedDebtsInCents, 0);

        await warm();
        assert.equal((await debts(`/${id}/cobros`, w.ana, { amountInCents: 400 })).status, 201);
        assert.equal(await xcache(), "MISS");
        assert.equal((await household(w)).openDebtsInCents, 600);

        await warm();
        assert.equal((await debts(`/${id}/anular`, w.ana, {})).status, 409);
        assert.equal(await xcache(), "HIT");
        assert.equal((await debts(`/${id}/cobros`, w.ana, { amountInCents: 600 })).status, 201);
        assert.equal(await xcache(), "MISS");
        assert.equal((await household(w)).openDebtsInCents, 0);
    });
});
