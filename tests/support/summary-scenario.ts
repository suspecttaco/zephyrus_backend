import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import assert from "node:assert/strict";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import type { IHouseholdProjectionRepository } from "../../src/domain/repositories/household-projection-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import { oracleSummary } from "./household-summary-oracle.js";

export interface Person {
    id: string;
    token: string;
}

export interface Household {
    groupId: string;
    ana: Person;
    beto: Person;
    carla: Person;
    dani: Person;
}

export interface Reply {
    status: number;
    body: Record<string, unknown>;
}

// Lo unico que el escenario necesita de un entorno: HTTP real, esperar a la proyeccion y los repositorios a comparar.
export interface ScenarioEnv {
    call(method: string, path: string, who: Person | undefined, body?: unknown): Promise<Reply>;
    categories: string[];
    settle(): Promise<void>;
    rebuild(): Promise<void>;
    repos: {
        expenseRepository: IExpenseRepository;
        settlementRepository: ISettlementRepository;
        householdProjectionRepository: IHouseholdProjectionRepository;
        expenseCategoryRepository: IExpenseCategoryRepository;
    };
}

export const WINDOW = { from: "2026-11-10T00:00:00.000Z", to: "2026-11-20T00:00:00.000Z" };

const day = (n: number): string => new Date(Date.UTC(2026, 10, n, 12)).toISOString();
export { day };

export async function createExpense(
    env: ScenarioEnv,
    h: Household,
    payer: Person,
    amountInCents: number,
    categoryId: string,
    date: string = day(10),
): Promise<string> {
    const reply = await env.call("POST", "/api/v1/gastos", payer, {
        groupId: h.groupId,
        categoryId,
        description: "Compra privada",
        amountInCents,
        date,
        split: splitFor(h, payer, amountInCents),
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

export function splitFor(h: Household, payer: Person, amountInCents: number) {
    if (payer.id === h.beto.id) return [{ userId: payer.id, amountInCents }];
    const share = Math.max(1, Math.floor(amountInCents / 3));
    return [
        { userId: payer.id, amountInCents: amountInCents - share },
        { userId: h.beto.id, amountInCents: share },
    ];
}

const SUFFIX = {
    NOTIFIED: "notificada",
    PAID_UNDER_REVIEW: "pagada_en_revision",
    VERIFIED_SETTLED: "verificada_liquidada",
    CANCELLED: "anulada",
} as const;

export type Target = keyof typeof SUFFIX;

export async function createSettlement(env: ScenarioEnv, h: Household, amountInCents: number): Promise<string> {
    const reply = await env.call("POST", "/api/v1/liquidaciones", h.ana, {
        groupId: h.groupId,
        fromUserId: h.beto.id,
        toUserId: h.carla.id,
        amountInCents,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

export async function transition(env: ScenarioEnv, h: Household, id: string, target: Target): Promise<Reply> {
    const actor = target === "PAID_UNDER_REVIEW" ? h.beto : h.carla;
    return env.call("PATCH", `/api/v1/liquidaciones/${id}/${SUFFIX[target]}`, actor, {});
}

const PATH_TO: Record<string, Target[]> = {
    CALCULATED_PENDING: [],
    NOTIFIED: ["NOTIFIED"],
    PAID_UNDER_REVIEW: ["NOTIFIED", "PAID_UNDER_REVIEW"],
    VERIFIED_SETTLED: ["NOTIFIED", "PAID_UNDER_REVIEW", "VERIFIED_SETTLED"],
    CANCELLED: ["CANCELLED"],
};

export async function settlementIn(
    env: ScenarioEnv,
    h: Household,
    amountInCents: number,
    status: keyof typeof PATH_TO,
): Promise<string> {
    const id = await createSettlement(env, h, amountInCents);
    for (const step of PATH_TO[status]) {
        const reply = await transition(env, h, id, step);
        assert.equal(reply.status, 200, `${step}: ${JSON.stringify(reply.body)}`);
    }
    return id;
}

// El resumen proyectado debe ser igual al calculado por el oraculo desde el modelo de escritura, campo por campo,
// tanto por HTTP como directamente en el almacen de la proyeccion, con y sin filtro de periodo.
export async function assertSummariesMatch(
    env: ScenarioEnv,
    households: readonly Household[],
    label: string,
): Promise<void> {
    await env.settle();
    for (const h of households) {
        const windows: [string, { from?: Date; to?: Date }][] = [
            ["", {}],
            [`?from=${WINDOW.from}&to=${WINDOW.to}`, { from: new Date(WINDOW.from), to: new Date(WINDOW.to) }],
            [`?from=${WINDOW.from}`, { from: new Date(WINDOW.from) }],
            [`?to=${WINDOW.to}`, { to: new Date(WINDOW.to) }],
        ];
        for (const [query, filter] of windows) {
            const expected = await oracleSummary(env.repos, h.groupId, filter);
            const stored = await env.repos.householdProjectionRepository.summarize(h.groupId, filter);
            assert.deepEqual(stored, expected, `${label} almacen ${query}`);
            const reply = await env.call("GET", `/api/v1/grupos/${h.groupId}/resumen${query}`, h.ana);
            assert.equal(reply.status, 200, `${label} ${query}`);
            const data = reply.body.data as Record<string, unknown>;
            const catalog = await env.repos.expenseCategoryRepository.list({ page: 1, limit: 100 });
            const names = new Map(catalog.items.map((category) => [category.id, category.name]));
            const byCategory = expected.expenses.byCategory.map((row) => ({
                ...row,
                categoryName: names.get(row.categoryId) ?? "Unknown",
            }));
            assert.deepEqual(data.expenses, { ...expected.expenses, byCategory }, `${label} http gastos ${query}`);
            assert.deepEqual(data.settlements, expected.settlements, `${label} http liquidaciones ${query}`);
            assert.deepEqual(data.consistency, { mode: "eventual", stale: false }, `${label} consistency`);
            const sum = (items: { totalInCents: number }[]) => items.reduce((acc, item) => acc + item.totalInCents, 0);
            assert.equal(sum(expected.expenses.byCategory), expected.expenses.totalInCents);
            assert.equal(sum(expected.expenses.byPayer), expected.expenses.totalInCents);
        }
    }
}

// Mulberry32: semilla fija, misma secuencia en cada corrida.
export function seeded(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface TrackedExpense {
    id: string;
    h: Household;
    payer: Person;
    amount: number;
}

interface TrackedSettlement {
    id: string;
    h: Household;
    status: "CALCULATED_PENDING" | "NOTIFIED" | "PAID_UNDER_REVIEW" | "VERIFIED_SETTLED" | "CANCELLED";
}

const NEXT: Record<string, Target | undefined> = {
    CALCULATED_PENDING: "NOTIFIED",
    NOTIFIED: "PAID_UNDER_REVIEW",
    PAID_UNDER_REVIEW: "VERIFIED_SETTLED",
};

export interface RandomRun {
    created: number;
    updated: number;
    deleted: number;
    settlements: number;
    transitions: number;
}

export async function runRandomSequence(
    env: ScenarioEnv,
    households: readonly Household[],
    options: { seed: number; operations: number; checkEvery: number },
): Promise<RandomRun> {
    const random = seeded(options.seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
    const between = (min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
    const expenses: TrackedExpense[] = [];
    const settlements: TrackedSettlement[] = [];
    const run: RandomRun = { created: 0, updated: 0, deleted: 0, settlements: 0, transitions: 0 };

    for (let step = 1; step <= options.operations; step += 1) {
        const h = pick(households);
        const roll = random();
        if (roll < 0.35 || expenses.length === 0) {
            const payer = pick([h.ana, h.beto, h.carla, h.dani]);
            const amount = between(2, 5000);
            const id = await createExpense(env, h, payer, amount, pick(env.categories), day(between(1, 28)));
            expenses.push({ id, h, payer, amount });
            run.created += 1;
        } else if (roll < 0.5) {
            const target = pick(expenses);
            const amount = between(2, 5000);
            const reply = await env.call("PATCH", `/api/v1/gastos/${target.id}`, target.h.ana, {
                amountInCents: amount,
                categoryId: pick(env.categories),
                split: splitFor(target.h, target.payer, amount),
            });
            assert.ok(reply.status < 500, JSON.stringify(reply.body));
            if (reply.status === 200) {
                target.amount = amount;
                run.updated += 1;
            }
        } else if (roll < 0.6) {
            const index = Math.floor(random() * expenses.length);
            const [target] = expenses.splice(index, 1);
            const reply = await env.call("DELETE", `/api/v1/gastos/${target.id}`, target.h.ana);
            assert.ok(reply.status < 500, String(reply.status));
            if (reply.status === 204) run.deleted += 1;
        } else if (roll < 0.78) {
            const id = await createSettlement(env, h, between(1, 300));
            settlements.push({ id, h, status: "CALCULATED_PENDING" });
            run.settlements += 1;
        } else if (roll < 0.93 && settlements.length > 0) {
            const target = pick(settlements);
            const next = random() < 0.2 ? "CANCELLED" : NEXT[target.status];
            if (next !== undefined) {
                const reply = await transition(env, target.h, target.id, next);
                assert.ok(reply.status < 500, JSON.stringify(reply.body));
                if (reply.status === 200) {
                    target.status = next;
                    run.transitions += 1;
                }
            }
        } else if (roll < 0.97 && settlements.length > 0) {
            const index = Math.floor(random() * settlements.length);
            const [target] = settlements.splice(index, 1);
            const reply = await env.call("DELETE", `/api/v1/liquidaciones/${target.id}`, target.h.ana);
            assert.ok(reply.status < 500, String(reply.status));
        } else {
            const reply = await env.call("POST", "/api/v1/liquidaciones/saldar", h.beto, {
                groupId: h.groupId,
                fromUserId: h.beto.id,
                toUserId: h.carla.id,
                amountInCents: between(1, 50),
            });
            assert.ok(reply.status < 500, JSON.stringify(reply.body));
        }
        if (step % options.checkEvery === 0) await assertSummariesMatch(env, households, `paso ${String(step)}`);
    }
    await assertSummariesMatch(env, households, "final");
    return run;
}

// Varios hogares: creacion, cambio de categoria, monto y reparto, borrado, liquidaciones en cada estado, saldar,
// cancelacion y borrado; compara con el oraculo tras cada fase y tras rebuild.
export async function runDeterministicScenario(
    env: ScenarioEnv,
    [h1, h2]: readonly [Household, Household],
): Promise<void> {
    const [c0, c1, c2] = env.categories;
    const households = [h1, h2];

    await assertSummariesMatch(env, households, "vacio");

    const e1 = await createExpense(env, h1, h1.carla, 3000, c0, day(12));
    const e2 = await createExpense(env, h1, h1.ana, 1500, c1, day(15));
    const e3 = await createExpense(env, h1, h1.dani, 800, c0, day(3));
    const e4 = await createExpense(env, h2, h2.beto, 999, c2, day(18));
    await assertSummariesMatch(env, households, "creaciones");

    const changed = await env.call("PATCH", `/api/v1/gastos/${e1}`, h1.ana, {
        categoryId: c1,
        amountInCents: 3600,
        split: [
            { userId: h1.carla.id, amountInCents: 2400 },
            { userId: h1.beto.id, amountInCents: 1200 },
        ],
    });
    assert.equal(changed.status, 200);
    const moved = await env.call("PATCH", `/api/v1/gastos/${e2}`, h1.ana, { date: day(25) });
    assert.equal(moved.status, 200);
    await assertSummariesMatch(env, households, "cambio de categoria, monto, reparto y fecha");

    assert.equal((await env.call("DELETE", `/api/v1/gastos/${e3}`, h1.ana)).status, 204);
    await assertSummariesMatch(env, households, "borrado de gasto");

    await settlementIn(env, h1, 40, "CALCULATED_PENDING");
    const notified = await settlementIn(env, h1, 50, "NOTIFIED");
    await settlementIn(env, h1, 60, "PAID_UNDER_REVIEW");
    await settlementIn(env, h1, 70, "VERIFIED_SETTLED");
    await settlementIn(env, h1, 80, "CANCELLED");
    await settlementIn(env, h2, 15, "NOTIFIED");
    await assertSummariesMatch(env, households, "liquidaciones en cada estado");

    const settled = await env.call("POST", "/api/v1/liquidaciones/saldar", h1.beto, {
        groupId: h1.groupId,
        fromUserId: h1.beto.id,
        toUserId: h1.carla.id,
        amountInCents: 30,
    });
    assert.equal(settled.status, 201, JSON.stringify(settled.body));
    await assertSummariesMatch(env, households, "saldar");

    assert.equal((await transition(env, h1, notified, "CANCELLED")).status, 200);
    const doomed = await settlementIn(env, h1, 90, "CALCULATED_PENDING");
    assert.equal((await env.call("DELETE", `/api/v1/liquidaciones/${doomed}`, h1.ana)).status, 204);
    await assertSummariesMatch(env, households, "cancelacion y borrado de liquidacion");

    assert.equal((await env.call("DELETE", `/api/v1/gastos/${e4}`, h2.ana)).status, 204);
    await assertSummariesMatch(env, households, "hogar vaciado de gastos");

    const before = await env.repos.householdProjectionRepository.summarize(h1.groupId, {});
    await env.rebuild();
    assert.deepEqual(await env.repos.householdProjectionRepository.summarize(h1.groupId, {}), before);
    await assertSummariesMatch(env, households, "tras rebuild");

    const final = await oracleSummary(env.repos, h1.groupId);
    assert.equal(final.expenses.count, 2);
    assert.equal(final.expenses.totalInCents, 3600 + 1500);
    assert.equal(final.settlements.byStatus.find((entry) => entry.status === SettlementStatus.CANCELLED)?.count, 2);
}
