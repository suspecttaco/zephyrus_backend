import assert from "node:assert/strict";
import { rows } from "./entities-support.js";
import type { Actor, Body } from "./entities-support.js";
import { UTILITIES_CATEGORY_ID } from "./my-share-http.js";
import type { MyShareWorld } from "./my-share-http.js";

export function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Random = () => number;

const int = (random: Random, min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
const pick = <T>(random: Random, items: readonly T[]): T => items[int(random, 0, items.length - 1)];

function partition(random: Random, total: number, parts: number): number[] {
    const cuts = Array.from({ length: parts - 1 }, () => int(random, 1, Math.max(1, total - 1))).sort((a, b) => a - b);
    const sizes = [...cuts, total].map((cut, index) => cut - (index === 0 ? 0 : [...cuts, total][index - 1]));
    return sizes.every((size) => size > 0) ? sizes : [...Array.from({ length: parts - 1 }, () => 0), total];
}

export interface StoryTrace {
    seed: number;
    steps: string[];
}

interface Tracked {
    expenses: { id: string; payer: Actor; amount: number }[];
    debts: { id: string; creditor: Actor; debtor: Actor }[];
    loans: { id: string; lender: Actor; borrower: Actor }[];
    settlements: { id: string; from: Actor }[];
    lists: string[];
}

// Cuatro tipos de reparto en el endpoint dedicado y el reparto directo: el cuadre no debe depender de como se calculo.
async function createExpense(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    const members = [world.ana, world.beto, world.carla, world.dora];
    const payer = pick(random, members);
    const count = int(random, 1, members.length);
    const participants = [...members].sort(() => random() - 0.5).slice(0, count);
    const amount = int(random, 200, 30_000);
    const common: Body = {
        groupId: world.group.id,
        categoryId: random() < 0.25 ? UTILITIES_CATEGORY_ID : world.categoryId,
        description: "historia",
        amountInCents: amount,
    };
    if (random() < 0.3 && tracked.lists.length > 0) common.shoppingListId = pick(random, tracked.lists);
    const kind = pick(random, ["direct", "equal", "percentage", "shares", "exact"] as const);
    let reply;
    if (kind === "direct") {
        const sizes = partition(random, amount, count);
        reply = await world.app.call("POST", "/api/v1/gastos", payer, {
            ...common,
            split: participants.map((who, index) => ({ userId: who.user.id, amountInCents: sizes[index] })),
        });
    } else {
        const { shoppingListId: _link, ...splitCommon } = common;
        const body: Body = { ...splitCommon, splitType: kind };
        if (kind === "equal") body.participants = participants.map((who) => ({ userId: who.user.id }));
        if (kind === "percentage") {
            const basis = partition(random, 10_000, count);
            body.participants = participants.map((who, index) => ({ userId: who.user.id, basisPoints: basis[index] }));
        }
        if (kind === "shares") {
            body.participants = participants.map((who) => ({ userId: who.user.id, shares: int(random, 1, 5) }));
        }
        if (kind === "exact") {
            const sizes = partition(random, amount, count);
            body.participants = participants.map((who, index) => ({
                userId: who.user.id,
                amountInCents: sizes[index],
            }));
        }
        reply = await world.app.call("POST", "/api/v1/gastos/repartir", payer, body);
    }
    if (reply.status === 201) tracked.expenses.push({ id: String(reply.body.id), payer, amount });
    return `expense ${kind} ${String(reply.status)}`;
}

async function editExpense(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    if (tracked.expenses.length === 0) return "edit skipped";
    const target = pick(random, tracked.expenses);
    const members = [world.ana, world.beto, world.carla, world.dora];
    const mode = pick(random, ["resplit", "amount", "link", "unlink", "category"] as const);
    let changes: Body;
    if (mode === "resplit" || mode === "amount") {
        const amount = mode === "amount" ? int(random, 200, 30_000) : target.amount;
        const count = int(random, 1, members.length);
        const chosen = [...members].sort(() => random() - 0.5).slice(0, count);
        const sizes = partition(random, amount, count);
        changes = {
            amountInCents: amount,
            split: chosen.map((who, index) => ({ userId: who.user.id, amountInCents: sizes[index] })),
        };
        if (mode === "amount") target.amount = amount;
    } else if (mode === "link") {
        changes = { shoppingListId: tracked.lists.length > 0 ? pick(random, tracked.lists) : null };
    } else if (mode === "unlink") {
        changes = { shoppingListId: null };
    } else {
        changes = { categoryId: random() < 0.5 ? UTILITIES_CATEGORY_ID : world.categoryId };
    }
    const reply = await world.app.call("PATCH", `/api/v1/gastos/${target.id}`, target.payer, changes);
    if (reply.status !== 200 && mode === "amount") target.amount = Number((await currentAmount(world, target)) ?? 0);
    return `edit ${mode} ${String(reply.status)}`;
}

async function currentAmount(world: MyShareWorld, target: Tracked["expenses"][number]): Promise<unknown> {
    const reply = await world.app.call("GET", `/api/v1/gastos/${target.id}`, target.payer);
    return reply.body.amountInCents;
}

async function removeExpense(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    if (tracked.expenses.length === 0) return "delete skipped";
    const index = int(random, 0, tracked.expenses.length - 1);
    const target = tracked.expenses[index];
    const reply = await world.app.call("DELETE", `/api/v1/gastos/${target.id}`, target.payer);
    if (reply.status === 204) tracked.expenses.splice(index, 1);
    return `delete ${String(reply.status)}`;
}

async function participationStep(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    if (tracked.expenses.length === 0) return "participation skipped";
    const target = pick(random, tracked.expenses);
    const members = [world.ana, world.beto, world.carla, world.dora];
    const detail = await world.app.call("GET", `/api/v1/gastos/${target.id}`, target.payer);
    const existing = (detail.body.participations as Body[] | undefined) ?? [];
    const mode = pick(random, ["add", "update", "remove"] as const);
    if (mode === "add" || existing.length === 0) {
        const reply = await world.app.call("POST", "/api/v1/participaciongastos", target.payer, {
            expenseId: target.id,
            userId: pick(random, members).user.id,
            amountInCents: int(random, 50, Math.max(50, Math.floor(target.amount / 3))),
        });
        return `participation add ${String(reply.status)}`;
    }
    const chosen = pick(random, existing);
    if (mode === "update") {
        const reply = await world.app.call("PATCH", `/api/v1/participaciongastos/${String(chosen.id)}`, target.payer, {
            amountInCents: int(random, 50, Math.max(50, Math.floor(target.amount / 3))),
        });
        return `participation update ${String(reply.status)}`;
    }
    const reply = await world.app.call("DELETE", `/api/v1/participaciongastos/${String(chosen.id)}`, target.payer);
    return `participation remove ${String(reply.status)}`;
}

async function debtStep(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    const members = [world.ana, world.beto, world.carla, world.dora];
    const mode = pick(random, ["create", "create", "collect", "dispute", "withdraw", "resolve", "cancel"] as const);
    if (mode === "create" || tracked.debts.length === 0) {
        const creditor = pick(random, members);
        const debtor = pick(
            random,
            members.filter((who) => who !== creditor),
        );
        const spent = int(random, 500, 20_000);
        const amount = int(random, 100, spent);
        const reply = await world.app.call("POST", "/api/v1/deudas-hogar", creditor, {
            groupId: world.group.id,
            debtorId: debtor.user.id,
            concept: "concepto historia",
            amountInCents: amount,
            source: { type: "NEW_EXPENSE", categoryId: world.categoryId, description: "por otro", spentInCents: spent },
        });
        if (reply.status === 201) tracked.debts.push({ id: String(reply.body.id), creditor, debtor });
        return `debt create ${String(reply.status)}`;
    }
    const target = pick(random, tracked.debts);
    const base = `/api/v1/deudas-hogar/${target.id}`;
    if (mode === "collect") {
        const reply = await world.app.call("POST", `${base}/cobros`, target.creditor, {
            amountInCents: int(random, 50, 2_500),
        });
        return `debt collect ${String(reply.status)}`;
    }
    if (mode === "dispute") {
        const reply = await world.app.call("POST", `${base}/disputar`, target.debtor, { reason: "no coincide" });
        return `debt dispute ${String(reply.status)}`;
    }
    if (mode === "withdraw") {
        const reply = await world.app.call("POST", `${base}/retirar-disputa`, target.debtor, {});
        return `debt withdraw ${String(reply.status)}`;
    }
    if (mode === "resolve") {
        const reply = await world.app.call("POST", `${base}/resolver-disputa`, target.creditor, {
            action: pick(random, ["KEEP", "CANCEL"] as const),
        });
        return `debt resolve ${String(reply.status)}`;
    }
    const reply = await world.app.call("POST", `${base}/anular`, target.creditor, {});
    return `debt cancel ${String(reply.status)}`;
}

async function loanStep(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    const members = [world.ana, world.beto, world.carla, world.dora];
    const mode = pick(random, ["create", "create", "pay", "pay", "liquidate"] as const);
    if (mode === "create" || tracked.loans.length === 0) {
        const lender = pick(random, members);
        const borrower = pick(
            random,
            members.filter((who) => who !== lender),
        );
        const reply = await world.app.call("POST", "/api/v1/prestamos", lender, {
            groupId: world.group.id,
            lenderId: lender.user.id,
            borrowerId: borrower.user.id,
            amountInCents: int(random, 300, 15_000),
            description: "prestamo historia",
        });
        if (reply.status === 201) tracked.loans.push({ id: String(reply.body.id), lender, borrower });
        return `loan create ${String(reply.status)}`;
    }
    const target = pick(random, tracked.loans);
    if (mode === "pay") {
        const reply = await world.app.call("POST", `/api/v1/prestamos/${target.id}/abonos`, target.borrower, {
            amountInCents: int(random, 50, 6_000),
        });
        return `loan pay ${String(reply.status)}`;
    }
    const reply = await world.app.call("POST", `/api/v1/prestamos/${target.id}/liquidar`, world.ana, {});
    return `loan liquidate ${String(reply.status)}`;
}

async function settlementStep(world: MyShareWorld, random: Random, tracked: Tracked): Promise<string> {
    const members = [world.ana, world.beto, world.carla, world.dora];
    const byId = new Map(members.map((who) => [who.user.id, who]));
    const pairsReply = await world.app.call("GET", `/api/v1/grupos/${world.group.id}/balance`, world.ana);
    const debts = rows(pairsReply.body);
    const mode = pick(random, ["direct", "direct", "flow", "cancel"] as const);
    if (debts.length === 0 && mode !== "flow") return "settlement skipped";
    if (mode === "direct" || mode === "flow") {
        const debt = debts.length === 0 ? undefined : pick(random, debts);
        if (debt === undefined) return "settlement skipped";
        const from = byId.get(String(debt.debtorId));
        const to = byId.get(String(debt.creditorId));
        if (from === undefined || to === undefined) return "settlement skipped";
        const amount = Math.max(1, Math.min(Number(debt.amountInCents), int(random, 50, 10_000)));
        const body = { groupId: world.group.id, fromUserId: from.user.id, toUserId: to.user.id, amountInCents: amount };
        if (mode === "direct") {
            const reply = await world.app.call("POST", "/api/v1/liquidaciones/saldar", from, body);
            return `settle direct ${String(reply.status)}`;
        }
        const created = await world.app.call("POST", "/api/v1/liquidaciones", from, body);
        if (created.status !== 201) return `settle flow create ${String(created.status)}`;
        const id = String(created.body.id);
        tracked.settlements.push({ id, from });
        let last = created.status;
        for (const estado of ["NOTIFIED", "PAID_UNDER_REVIEW", "VERIFIED_SETTLED"]) {
            const reply = await world.app.call("PATCH", `/api/v1/liquidaciones/${id}/estado`, world.ana, { estado });
            last = reply.status;
            if (reply.status >= 400) break;
        }
        return `settle flow ${String(last)}`;
    }
    if (tracked.settlements.length === 0) return "settlement cancel skipped";
    const target = pick(random, tracked.settlements);
    const reply = await world.app.call("PATCH", `/api/v1/liquidaciones/${target.id}/estado`, world.ana, {
        estado: "CANCELLED",
    });
    return `settle cancel ${String(reply.status)}`;
}

export async function assertReconciled(world: MyShareWorld, label: string): Promise<void> {
    const nets = await world.nets();
    const pairReply = await world.app.call("GET", `/api/v1/grupos/${world.group.id}/balance`, world.ana);
    const expectedPairs = new Map<string, Map<string, number>>();
    const note = (member: string, other: string, cents: number) => {
        const row = expectedPairs.get(member) ?? new Map<string, number>();
        row.set(other, (row.get(other) ?? 0) + cents);
        expectedPairs.set(member, row);
    };
    for (const entry of rows(pairReply.body)) {
        const cents = Number(entry.amountInCents);
        note(String(entry.creditorId), String(entry.debtorId), cents);
        note(String(entry.debtorId), String(entry.creditorId), -cents);
    }
    for (const who of [world.ana, world.beto, world.carla, world.dora]) {
        const summary = await world.data(who);
        const lines: Body[] = [];
        for (let page = 1; ; page += 1) {
            const reply = await world.detail(who, `limit=100&page=${String(page)}`);
            assert.equal(reply.status, 200, label);
            lines.push(...rows(reply.body));
            if (page >= Number(reply.body.totalPages)) break;
        }
        const byCounterparty = new Map<string, number>();
        let sum = 0;
        for (const line of lines) {
            const signed = (line.direction === "owed_to_me" ? 1 : -1) * Number(line.amountInCents);
            sum += signed;
            const key = String(line.counterpartyUserId);
            byCounterparty.set(key, (byCounterparty.get(key) ?? 0) + signed);
        }
        const live = nets.get(who.user.id) ?? 0;
        assert.equal(sum, live, `${label}: suma de lineas vs /balances`);
        assert.equal(summary.netInCents, live, `${label}: netInCents vs /balances`);
        const expected = expectedPairs.get(who.user.id) ?? new Map<string, number>();
        for (const key of new Set([...byCounterparty.keys(), ...expected.keys()])) {
            assert.equal(byCounterparty.get(key) ?? 0, expected.get(key) ?? 0, `${label}: par ${key}`);
        }
        const fromSummary = new Map(
            (summary.counterparties as Body[]).map((entry) => [String(entry.userId), Number(entry.netInCents)]),
        );
        for (const [key, cents] of expected) assert.equal(fromSummary.get(key) ?? 0, cents, `${label}: resumen ${key}`);
        assert.equal(summary.reconciled, true, `${label}: reconciled`);
        const origins = (summary.byOrigin as Body[]).reduce((total, entry) => total + Number(entry.netInCents), 0);
        assert.equal(origins, live, `${label}: suma por origen`);
    }
}

export async function runStory(
    world: MyShareWorld,
    seed: number,
    steps: number,
    options: { checkEvery?: number } = {},
): Promise<StoryTrace> {
    const random = seededRandom(seed);
    const tracked: Tracked = { expenses: [], debts: [], loans: [], settlements: [], lists: [] };
    for (let index = 0; index < 2; index += 1)
        tracked.lists.push(await world.shoppingList(world.ana, `Lista ${String(index)}`));
    const trace: StoryTrace = { seed, steps: [] };
    const operations = [
        createExpense,
        createExpense,
        createExpense,
        createExpense,
        editExpense,
        editExpense,
        removeExpense,
        participationStep,
        debtStep,
        debtStep,
        debtStep,
        loanStep,
        loanStep,
        settlementStep,
        settlementStep,
    ];
    for (let step = 0; step < steps; step += 1) {
        const operation = pick(random, operations);
        const outcome = await operation(world, random, tracked);
        trace.steps.push(outcome);
        assert.ok(!/ 5\d\d$/.test(outcome), `seed ${String(seed)} paso ${String(step)}: ${outcome}`);
        if ((step + 1) % (options.checkEvery ?? 1) === 0) {
            await assertReconciled(world, `seed ${String(seed)} paso ${String(step)} (${outcome})`);
        }
    }
    await assertReconciled(world, `seed ${String(seed)} final`);
    return trace;
}
