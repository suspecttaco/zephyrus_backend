import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import type { ComputeInput, ComputeOutput, ComputePool, ComputeTaskName } from "../../src/application/compute-pool.js";
import { createComputeTasks } from "../../src/application/compute/index.js";
import { Budget } from "../../src/domain/entities/budget.js";
import type {
    ExpenseFact,
    IReportDataRepository,
    ShareFact,
} from "../../src/domain/repositories/report-data-repository.js";
import { withEntities } from "./entities-support.js";
import { DECEMBER_FIRST, NOVEMBER_FIRST, reportsHttpWorld } from "./reports-http.js";

// Los mismos umbrales que el contraste de N7a: el reporte debe tardar >= 1 s en el hilo que lo ejecuta.
export const HEALTH_THRESHOLD_MS = 250;
export const BLOCKED_MIN_MS = 500;
const TARGET_TASK_MS = 1600;
// Con carga externa la calibración sobreestima: miles de presupuestos encarecen el payload en el hilo principal, no el pool.
const MAX_BUDGETS = 1500;
export const EXPENSES = 100_000;
const TICK_MS = 10;

const DAY_MS = Date.UTC(2026, 10, 10);

function syntheticTask(budgetCount: number): ComputeInput<"reports.budget-vs-actual"> {
    const categories = Array.from({ length: budgetCount }, () => randomUUID());
    return {
        window: { fromMs: NOVEMBER_FIRST.getTime(), toMs: DECEMBER_FIRST.getTime() },
        budgets: categories.map((categoryId) => ({
            budgetId: randomUUID(),
            categoryId,
            limitInCents: 1000,
            fromMs: NOVEMBER_FIRST.getTime(),
            toMs: DECEMBER_FIRST.getTime(),
        })),
        expenses: Array.from({ length: EXPENSES }, (_, index) => ({
            categoryId: categories[index % budgetCount],
            amountInCents: 5,
            dateMs: DAY_MS + index,
        })),
    };
}

// El coste del reporte es O(presupuestos x gastos): se calibra el número de presupuestos para que dure ~TARGET_TASK_MS.
function calibrateBudgets(): number {
    const run = createComputeTasks({ threadId: 0 })["reports.budget-vs-actual"];
    const probe = 100;
    const task = syntheticTask(probe);
    // La muestra más rápida de varias: bajo carga una lenta subestimaría la velocidad.
    let fastest = Number.POSITIVE_INFINITY;
    for (let sample = 0; sample < 3; sample += 1) {
        const start = performance.now();
        run(task);
        fastest = Math.min(fastest, performance.now() - start);
    }
    const perBudget = Math.max(fastest, 1) / probe;
    return Math.min(Math.ceil(TARGET_TASK_MS / perBudget), MAX_BUDGETS);
}

export interface Measurement {
    reportStatus: number;
    healthStatus: number;
    healthMs: number;
    maxLoopGapMs: number;
    reportMs: number;
    budgets: number;
}

export async function measure(pool: ComputePool): Promise<Measurement> {
    // Se calibra justo antes de medir: al importar el módulo la suite completa aún compite por CPU.
    const budgetCount = calibrateBudgets();
    const fixture = syntheticTask(budgetCount);
    const facts: ExpenseFact[] = fixture.expenses.map((expense, index) => ({
        id: String(index),
        categoryId: expense.categoryId,
        paidBy: "payer",
        amountInCents: expense.amountInCents,
        date: new Date(expense.dateMs),
    }));
    const reportData: IReportDataRepository = {
        expenseFacts: () => Promise.resolve(facts),
        shareFacts: () => Promise.resolve([]),
        movementFacts: () => Promise.resolve([]),
        monthlyMovementFacts: () => Promise.resolve([]),
    };
    let baseURL = "";
    let health: Promise<{ status: number; endedAt: number }> | undefined;
    let healthStart = 0;
    // El ping sale justo antes de despachar la tarea: con inline la tarea ocupa el hilo antes de poder atenderlo.
    const observed: ComputePool = {
        driver: pool.driver,
        run<N extends ComputeTaskName>(task: N, payload: ComputeInput<N>): Promise<ComputeOutput<N>> {
            if (task === "reports.budget-vs-actual" && health === undefined) {
                healthStart = performance.now();
                health = fetch(`${baseURL}/api/v1/health`).then((response) => ({
                    status: response.status,
                    endedAt: performance.now(),
                }));
            }
            return pool.run(task, payload);
        },
        stats: () => pool.stats(),
        close: () => pool.close(),
    };

    let result: Measurement | undefined;
    await withEntities(
        async (app) => {
            baseURL = app.baseURL;
            const w = await reportsHttpWorld(app);
            for (let index = 0; index < budgetCount; index += 1) {
                await app.repos.budgetRepository.save(
                    Budget.create({
                        id: randomUUID(),
                        groupId: w.group.id,
                        categoryId: fixture.budgets[index].categoryId,
                        limitAmountInCents: 1000,
                        periodStart: NOVEMBER_FIRST,
                        periodEnd: DECEMBER_FIRST,
                        createdBy: w.ana.user.id,
                    }),
                );
            }
            let last = performance.now();
            let maxGap = 0;
            const timer = setInterval(() => {
                const now = performance.now();
                maxGap = Math.max(maxGap, now - last - TICK_MS);
                last = now;
            }, TICK_MS);
            const start = performance.now();
            const report = await w.get("gasto-vs-presupuesto", w.ana);
            const reportMs = performance.now() - start;
            const answered = await health;
            clearInterval(timer);
            if (!answered) throw new Error("health ping was never sent");
            result = {
                reportStatus: report.status,
                healthStatus: answered.status,
                healthMs: answered.endedAt - healthStart,
                maxLoopGapMs: maxGap,
                reportMs,
                budgets: budgetCount,
            };
        },
        {
            computePool: observed,
            reportDataRepository: reportData,
            requestLogging: false,
            health: { compute: () => pool.stats() },
        },
    );
    if (!result) throw new Error("no measurement");
    return result;
}

const ANALYTICS_QUERY = "from=2026-06-01T06:00:00Z&to=2026-12-01T06:00:00Z";
const ANALYTICS_SPAN_MS = DECEMBER_FIRST.getTime() - Date.UTC(2026, 5, 1, 6);

function analyticsFacts(): { expenses: ExpenseFact[]; shares: ShareFact[] } {
    const payers = Array.from({ length: 7 }, () => randomUUID());
    const start = Date.UTC(2026, 5, 1, 6);
    const step = Math.floor(ANALYTICS_SPAN_MS / EXPENSES);
    const expenses = Array.from({ length: EXPENSES }, (_, index) => ({
        id: String(index),
        categoryId: "category",
        paidBy: payers[index % payers.length],
        amountInCents: 100 + ((index * 37) % 5000),
        date: new Date(start + index * step),
    }));
    const shares = expenses.flatMap((expense, index) =>
        index % 3 === 0
            ? []
            : [{ expenseId: expense.id, userId: payers[(index + 1) % payers.length], amountInCents: 50 }],
    );
    return { expenses, shares };
}

// Tiempo de la tarea sola en el hilo principal: la muestra más rápida, porque bajo carga una lenta subestima.
function isolatedAnalyticsMs(facts: ReturnType<typeof analyticsFacts>): number {
    const run = createComputeTasks({ threadId: 0 })["reports.household-analytics"];
    const input: ComputeInput<"reports.household-analytics"> = {
        months: Array.from({ length: 6 }, (_, index) => ({
            month: String(index),
            fromMs: Date.UTC(2026, 5 + index, 1, 6),
            toMs: Date.UTC(2026, 6 + index, 1, 6),
            complete: true,
        })),
        memberIds: [],
        expenses: facts.expenses.map(({ id, paidBy, amountInCents, date }) => ({
            id,
            paidBy,
            amountInCents,
            dateMs: date.getTime(),
        })),
        shares: facts.shares,
    };
    let fastest = Number.POSITIVE_INFINITY;
    for (let sample = 0; sample < 3; sample += 1) {
        const start = performance.now();
        run(input);
        fastest = Math.min(fastest, performance.now() - start);
    }
    return fastest;
}

export interface AnalyticsMeasurement extends Omit<Measurement, "budgets"> {
    isolatedMs: number;
}

export async function measureAnalytics(pool: ComputePool): Promise<AnalyticsMeasurement> {
    const facts = analyticsFacts();
    const isolatedMs = isolatedAnalyticsMs(facts);
    const reportData: IReportDataRepository = {
        expenseFacts: () => Promise.resolve(facts.expenses),
        shareFacts: () => Promise.resolve(facts.shares),
        movementFacts: () => Promise.resolve([]),
        monthlyMovementFacts: () => Promise.resolve([]),
    };
    let baseURL = "";
    let health: Promise<{ status: number; endedAt: number }> | undefined;
    let healthStart = 0;
    // El ping sale justo antes de despachar la tarea de analítica: con inline la tarea ocupa el hilo antes de atenderlo.
    const observed: ComputePool = {
        driver: pool.driver,
        run<N extends ComputeTaskName>(task: N, payload: ComputeInput<N>): Promise<ComputeOutput<N>> {
            if (task === "reports.household-analytics" && health === undefined) {
                healthStart = performance.now();
                health = fetch(`${baseURL}/api/v1/health`).then((response) => ({
                    status: response.status,
                    endedAt: performance.now(),
                }));
            }
            return pool.run(task, payload);
        },
        stats: () => pool.stats(),
        close: () => pool.close(),
    };
    let result: AnalyticsMeasurement | undefined;
    await withEntities(
        async (app) => {
            baseURL = app.baseURL;
            const w = await reportsHttpWorld(app);
            let last = performance.now();
            let maxGap = 0;
            const timer = setInterval(() => {
                const now = performance.now();
                maxGap = Math.max(maxGap, now - last - TICK_MS);
                last = now;
            }, TICK_MS);
            const start = performance.now();
            const report = await w.get("analitica", w.ana, ANALYTICS_QUERY);
            const reportMs = performance.now() - start;
            const answered = await health;
            clearInterval(timer);
            if (!answered) throw new Error("health ping was never sent");
            const data = report.body.data as { summary?: { expenseCount?: number } } | undefined;
            assert.equal(data?.summary?.expenseCount, EXPENSES);
            result = {
                reportStatus: report.status,
                healthStatus: answered.status,
                healthMs: answered.endedAt - healthStart,
                maxLoopGapMs: maxGap,
                reportMs,
                isolatedMs,
            };
        },
        {
            computePool: observed,
            reportDataRepository: reportData,
            reportMaxFacts: EXPENSES,
            requestLogging: false,
            now: () => new Date("2026-11-24T18:00:00Z"),
            health: { compute: () => pool.stats() },
        },
    );
    if (!result) throw new Error("no measurement");
    return result;
}
