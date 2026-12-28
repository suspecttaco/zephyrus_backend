import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ComputePool } from "../src/application/compute-pool.js";
import { GetAnalyticsReport } from "../src/application/use-cases/reports/get-analytics-report.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import type { ReportCache } from "../src/application/report-cache.js";
import { resolveAnalyticsPeriod } from "../src/application/report-period.js";
import type { ReportPeriod } from "../src/application/report-period.js";
import { MovementType } from "../src/domain/enums.js";
import { ComputeUnavailableError, ForbiddenError, UnprocessableEntityError } from "../src/domain/errors.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { addAccount, addExpense, addMovement, addShare } from "./support/report-facts.js";
import { NOW, reportsWorld } from "./support/reports-world.js";
import type { ReportsWorld } from "./support/reports-world.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const period = resolveAnalyticsPeriod({}, NOW, DEFAULT_TIME_ZONE);
const run = (w: ReportsWorld, context = w.people.member, window: ReportPeriod = period) =>
    w.analytics.execute({ context, groupId: DEMO_GROUP_ID, period: window });

void test("R1: un hogar sin gastos responde la serie completa en cero, miembros en cero y deudas saldadas", async () => {
    const w = await reportsWorld();
    const report = await run(w);
    assert.equal(report.groupId, DEMO_GROUP_ID);
    assert.equal(report.asOf.getTime(), NOW.getTime());
    assert.deepEqual(report.period, period);
    assert.deepEqual(
        report.series.map((row) => [row.month, row.totalInCents, row.expenseCount]),
        ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month) => [month, 0, 0]),
    );
    assert.equal(report.summary.totalInCents, 0);
    assert.equal(report.trend.direction, "flat");
    assert.equal(report.members.length, 3);
    assert.ok(report.members.every((member) => member.paidInCents === 0 && member.owedInCents === 0));
    assert.equal(report.debts.nodes.length, 3);
    assert.equal(report.debts.settled, true);
    assert.deepEqual(report.debts.edges, []);
});

void test("R3/R6/R7: con gastos de varios meses compone serie, miembros y deudas", async () => {
    const w = await reportsWorld();
    const first = await addExpense(w.repos, {
        amountInCents: 3000,
        paidBy: DEMO_USER_ID,
        date: new Date("2026-09-10T12:00:00Z"),
    });
    await addShare(w.repos, first.id, DEMO_USER_ID, 1000);
    await addShare(w.repos, first.id, OTHER_USER_ID, 2000);
    await addExpense(w.repos, { amountInCents: 500, paidBy: OTHER_USER_ID, date: new Date("2026-11-02T12:00:00Z") });
    await w.owes(OTHER_USER_ID, DEMO_USER_ID, 2000);
    const report = await run(w);
    const byMonth = Object.fromEntries(report.series.map((row) => [row.month, row]));
    assert.equal(byMonth["2026-09"].totalInCents, 3000);
    assert.equal(byMonth["2026-10"].totalInCents, 0);
    assert.equal(byMonth["2026-10"].changePercent, -100);
    assert.equal(byMonth["2026-11"].totalInCents, 500);
    assert.deepEqual(byMonth["2026-09"].from, new Date("2026-09-01T06:00:00Z"));
    assert.deepEqual(byMonth["2026-09"].to, new Date("2026-10-01T06:00:00Z"));
    assert.equal(report.summary.totalInCents, 3500);
    const ana = report.members.find((member) => member.userId === DEMO_USER_ID);
    assert.ok(ana);
    assert.deepEqual(ana.paidByMonthInCents, [0, 0, 0, 3000, 0, 0]);
    assert.deepEqual(ana.owedByMonthInCents, [0, 0, 0, 1000, 0, 0]);
    assert.deepEqual(report.debts.edges, [{ debtorId: OTHER_USER_ID, creditorId: DEMO_USER_ID, amountInCents: 2000 }]);
    assert.equal(report.debts.totalTransferInCents, 2000);
});

void test("R2/R4: complete depende de la ventana y de now; el mes en curso nunca es completo", async () => {
    const w = await reportsWorld();
    const byDefault = await run(w);
    assert.deepEqual(
        byDefault.series.map((row) => row.complete),
        [true, true, true, true, true, false],
    );
    assert.equal(byDefault.summary.monthsCounted, 5);
    const free = await run(w, w.people.member, {
        from: new Date("2026-09-15T00:00:00Z"),
        to: new Date("2026-11-10T00:00:00Z"),
    });
    assert.deepEqual(
        free.series.map((row) => [row.month, row.complete]),
        [
            ["2026-09", false],
            ["2026-10", true],
            ["2026-11", false],
        ],
    );
    const current = await run(w, w.people.member, {
        from: new Date("2026-11-01T06:00:00Z"),
        to: new Date("2026-12-01T06:00:00Z"),
    });
    assert.equal(current.summary.monthsCounted, 0);
    assert.equal(current.summary.averageMonthlyInCents, null);
    assert.equal(current.trend.direction, "insufficient_data");
});

void test("R9: miembro de cualquier rol lee; el ajeno y el administrador del sistema reciben Forbidden exista o no el hogar", async () => {
    const w = await reportsWorld();
    for (const context of [w.people.groupAdmin, w.people.member, w.people.reader]) {
        assert.ok(await run(w, context));
    }
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => w.analytics.execute({ context: w.people.outsider, groupId, period }),
            ForbiddenError,
        );
    }
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => w.analytics.execute({ context: w.people.globalAdmin, groupId, period }),
            ForbiddenError,
        );
    }
});

void test("R9: la autorizacion ocurre antes de leer la cache", async () => {
    let reads = 0;
    const reportCache: ReportCache = {
        read: (_input, load) => {
            reads += 1;
            return load();
        },
    };
    const w = await reportsWorld({ reportCache });
    await assert.rejects(() => run(w, w.people.outsider), ForbiddenError);
    assert.equal(reads, 0);
    await run(w);
    assert.equal(reads, 1);
});

void test("R10: un ComputeError se propaga sin envolver", async () => {
    const error = new ComputeUnavailableError("saturated");
    const pool: ComputePool = {
        driver: "inline",
        run: () => Promise.reject(error),
        stats: () => ({
            driver: "inline",
            totalWorkers: 0,
            busyWorkers: 0,
            idleWorkers: 0,
            pendingTasks: 0,
            activeTasks: 0,
        }),
        close: () => Promise.resolve(),
    };
    const w = await reportsWorld({ computePool: pool });
    await assert.rejects(
        () => run(w),
        (thrown: unknown) => thrown === error,
    );
});

void test("R10: exceso de gastos o de participaciones sobre el tope responde UnprocessableEntity sin ejecutar la tarea", async () => {
    const executed: string[] = [];
    const guarded: ComputePool = {
        driver: "inline",
        run: (task) => {
            executed.push(task);
            return Promise.reject(new Error("no debia ejecutarse"));
        },
        stats: () => ({
            driver: "inline",
            totalWorkers: 0,
            busyWorkers: 0,
            idleWorkers: 0,
            pendingTasks: 0,
            activeTasks: 0,
        }),
        close: () => Promise.resolve(),
    };
    const date = new Date("2026-11-02T12:00:00Z");
    const shares = await reportsWorld({ maxFacts: 1, computePool: guarded });
    const only = await addExpense(shares.repos, { amountInCents: 1, date });
    await addShare(shares.repos, only.id, DEMO_USER_ID, 1);
    await addShare(shares.repos, only.id, OTHER_USER_ID, 0);
    await assert.rejects(() => run(shares), UnprocessableEntityError);

    const expenses = await reportsWorld({ maxFacts: 1, computePool: guarded });
    await addExpense(expenses.repos, { amountInCents: 1, date });
    await addExpense(expenses.repos, { amountInCents: 2, date });
    await assert.rejects(() => run(expenses), UnprocessableEntityError);
    assert.ok(executed.every((task) => task === "reports.simplified-debts"));

    const exact = await reportsWorld({ maxFacts: 1 });
    await addExpense(exact.repos, { amountInCents: 1, date });
    assert.equal((await run(exact)).summary.expenseCount, 1);
});

void test("R9/R11: el valor que entra a la cache solo trae userId y cifras, sin cuentas ni movimientos personales", async () => {
    const stored: unknown[] = [];
    const reportCache: ReportCache = {
        read: async (_input, load) => {
            const value = await load();
            stored.push(value);
            return value;
        },
    };
    const w = await reportsWorld({ reportCache });
    const account = await addAccount(w.repos, {
        userId: OTHER_USER_ID,
        name: "CUENTA-SECRETA",
        balanceInCents: 77_777,
    });
    await addMovement(w.repos, account.id, {
        type: MovementType.EXPENSE,
        amountInCents: 4242,
        date: new Date("2026-11-03T12:00:00Z"),
    });
    await addExpense(w.repos, { amountInCents: 900, paidBy: OTHER_USER_ID, date: new Date("2026-11-04T12:00:00Z") });
    const report = await run(w, w.people.member);
    const serialized = JSON.stringify(stored) + JSON.stringify(report);
    for (const secret of ["CUENTA-SECRETA", account.id, "77777", "4242"]) {
        assert.equal(serialized.includes(secret), false, secret);
    }
    assert.equal(stored.length, 1);
    assert.equal(report.summary.totalInCents, 900);
});

void test("R11: el valor cacheado sobrevive al viaje por JSON y produce la misma respuesta", async () => {
    let cached: string | undefined;
    const reportCache: ReportCache = {
        read: async <T>(_input: unknown, load: () => Promise<T>): Promise<T> => {
            cached ??= JSON.stringify(await load());
            return JSON.parse(cached) as T;
        },
    };
    const via = await reportsWorld({ reportCache });
    await addExpense(via.repos, { amountInCents: 1234, date: new Date("2026-10-05T12:00:00Z") });
    const direct = new GetAnalyticsReport({
        groups: via.repos.groupRepository,
        memberships: via.repos.groupMembershipRepository,
        reportData: via.repos.reportDataRepository,
        crossBalances: via.repos.crossBalanceRepository,
        computePool: new InlineComputePool(),
        now: () => NOW,
    });
    const input = { context: via.people.member, groupId: DEMO_GROUP_ID, period };
    assert.deepEqual(await via.analytics.execute(input), await direct.execute(input));
});
