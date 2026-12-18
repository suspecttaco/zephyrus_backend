import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveAnalyticsPeriod } from "../src/application/report-period.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { addExpense, addShare } from "./support/report-facts.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { NOW, reportsWorld } from "./support/reports-world.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const MONTHS = ["2026-08", "2026-09", "2026-10"];

void test("R3/R6/R8: por mes y por persona coincide con un oraculo escrito sobre los datos (definicion de pagado y debido)", async () => {
    const w = await reportsWorld();
    const plan: [string, string, number, [string, number][]][] = [
        ["2026-08-05T15:00:00Z", DEMO_USER_ID, 4000, [[OTHER_USER_ID, 1000]]],
        ["2026-08-20T15:00:00Z", OTHER_USER_ID, 900, []],
        [
            "2026-09-12T15:00:00Z",
            DEMO_USER_ID,
            3000,
            [
                [DEMO_USER_ID, 1000],
                [OTHER_USER_ID, 2000],
            ],
        ],
        [
            "2026-10-15T15:00:00Z",
            OTHER_USER_ID,
            1700,
            [
                [DEMO_USER_ID, 500],
                [OTHER_USER_ID, 700],
            ],
        ],
        ["2026-10-16T15:00:00Z", DEMO_USER_ID, 250, []],
    ];
    for (const [date, paidBy, amountInCents, shares] of plan) {
        const expense = await addExpense(w.repos, { amountInCents, paidBy, date: new Date(date) });
        for (const [userId, cents] of shares) await addShare(w.repos, expense.id, userId, cents);
    }
    const report = await w.analytics.execute({
        context: w.people.member,
        groupId: DEMO_GROUP_ID,
        period: resolveAnalyticsPeriod({}, NOW, DEFAULT_TIME_ZONE),
    });
    for (const month of MONTHS) {
        const paid = new Map<string, number>();
        const owed = new Map<string, number>();
        const add = (map: Map<string, number>, userId: string, cents: number) =>
            map.set(userId, (map.get(userId) ?? 0) + cents);
        for (const [date, paidBy, amountInCents, shares] of plan) {
            if (!date.startsWith(month)) continue;
            add(paid, paidBy, amountInCents);
            for (const [userId, cents] of shares) add(owed, userId, cents);
            add(owed, paidBy, amountInCents - shares.reduce((sum, [, cents]) => sum + cents, 0));
        }
        const index = report.series.findIndex((row) => row.month === month);
        assert.ok(index >= 0, month);
        for (const userId of new Set([...paid.keys(), ...owed.keys()])) {
            const member = report.members.find((row) => row.userId === userId);
            assert.ok(member, `${month} ${userId}`);
            assert.equal(member.paidByMonthInCents[index], paid.get(userId) ?? 0, `${month} paid ${userId}`);
            assert.equal(member.owedByMonthInCents[index], owed.get(userId) ?? 0, `${month} owed ${userId}`);
        }
        const total = [...paid.values()].reduce((sum, cents) => sum + cents, 0);
        assert.equal(report.series[index].totalInCents, total, `${month} total`);
    }
    assert.equal(report.summary.totalInCents, 4000 + 900 + 3000 + 1700 + 250);
});

void test("R3/R6/R7: coherente con distribucion-gastos, balance y GET /grupos/:id/deudas del mismo hogar y ventana", async () => {
    await withEntities(
        async (app) => {
            const w = await reportsHttpWorld(app);
            await w.spend({
                amountInCents: 3000,
                date: new Date("2026-10-10T12:00:00Z"),
                shares: [
                    [w.ana, 1000],
                    [w.beto, 1500],
                ],
            });
            await w.spend({ amountInCents: 1000, paidBy: w.beto, date: new Date("2026-11-04T12:00:00Z") });
            await w.spend({ amountInCents: 700, paidBy: w.lector, date: new Date("2026-09-04T12:00:00Z") });
            await w.owes(w.beto, w.ana, 1500);
            await w.owes(w.lector, w.ana, 300);
            await w.owes(w.ana, w.beto, 100);

            const from = "2026-09-01T06:00:00Z";
            const to = "2026-12-01T06:00:00Z";
            const query = `from=${from}&to=${to}`;
            const analytics = (await w.get("analitica", w.ana, query)).body.data as Body;
            const distribution = ((await w.get("distribucion-gastos", w.ana, query)).body.data as Body)
                .household as Body;
            const summary = analytics.summary as Body;
            assert.equal(summary.expenseCount, distribution.expenseCount);
            assert.equal(summary.totalInCents, distribution.totalInCents);
            const members = analytics.members as Body[];
            for (const person of distribution.byPerson as Body[]) {
                const member = members.find((row) => row.userId === person.userId);
                assert.equal(member?.paidInCents, person.paidInCents);
                assert.equal(member?.owedInCents, person.owedInCents);
            }
            const sum = (key: string) => members.reduce((total, row) => total + (row[key] as number), 0);
            assert.equal(sum("paidInCents"), summary.totalInCents);
            assert.equal(sum("owedInCents"), summary.totalInCents);

            const balance = ((await w.get("balance", w.ana, query)).body.data as Body).household as Body;
            const debts = analytics.debts as Body;
            assert.deepEqual(debts.nodes, balance.members);

            const plan = await app.call("GET", `/api/v1/grupos/${w.group.id}/deudas`, w.ana);
            assert.equal(plan.status, 200);
            const planned = (plan.body.data ?? plan.body) as unknown;
            assert.deepEqual(debts.edges, planned);
            assert.ok((debts.edges as unknown[]).length >= 2);
        },
        { now: () => NOW },
    );
});
