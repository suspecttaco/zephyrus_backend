import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const repartir = (who: Actor, amountInCents: number) =>
        app.call("POST", "/api/v1/gastos/repartir", who, {
            groupId: group.id,
            categoryId,
            description: "Gasto",
            amountInCents,
            splitType: "equal",
            participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
        });
    const nets = async (): Promise<Body[]> =>
        rows((await app.call("GET", `/api/v1/grupos/${group.id}/balances`, ana)).body);
    const netOf = async (user: Actor) => (await nets()).find((entry) => entry.userId === user.user.id)?.netInCents;
    const expenseCount = async () => rows((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).body).length;
    return { ana, beto, group, categoryId, repartir, nets, netOf, expenseCount };
}

void test("R5: veinte repartos simultaneos del mismo hogar suman exactamente sus deltas", async () => {
    await withEntities(async (app) => {
        const { ana, beto, repartir, netOf, expenseCount } = await household(app);
        const replies = await Promise.all(Array.from({ length: 20 }, () => repartir(ana, 200)));
        assert.ok(replies.every((reply) => reply.status === 201));
        assert.equal(await netOf(ana), 20 * 100);
        assert.equal(await netOf(beto), -20 * 100);
        assert.equal(await expenseCount(), 20);
    });
});

void test("R5: repartir concurrente con saldar y con POST /gastos termina sin 5xx y con el saldo exacto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, categoryId, repartir, netOf } = await household(app);
        assert.equal((await repartir(ana, 1000)).status, 201);
        const post = () =>
            app.call("POST", "/api/v1/gastos", ana, {
                groupId: group.id,
                categoryId,
                description: "Directo",
                amountInCents: 100,
                split: [
                    { userId: ana.user.id, amountInCents: 50 },
                    { userId: beto.user.id, amountInCents: 50 },
                ],
            });
        const settle = () =>
            app.call("POST", "/api/v1/liquidaciones/saldar", beto, {
                groupId: group.id,
                fromUserId: beto.user.id,
                toUserId: ana.user.id,
                amountInCents: 100,
            });
        const replies = await Promise.all([repartir(ana, 300), settle(), post(), repartir(ana, 500), settle()]);
        assert.ok(replies.every((reply) => reply.status < 500));
        assert.deepEqual(
            replies.map((reply) => reply.status),
            [201, 201, 201, 201, 201],
        );
        // 500 + 150 + 50 + 250 de deuda menos 200 saldados.
        assert.equal(await netOf(ana), 500 + 150 + 50 + 250 - 200);
    });
});

void test("R11: lecturas intercaladas con repartos siempre suman 0", async () => {
    await withEntities(async (app) => {
        const { ana, group, repartir } = await household(app);
        const writes = Array.from({ length: 15 }, (_, index) => repartir(ana, 101 + index));
        const reads = Array.from({ length: 30 }, async () =>
            app.call("GET", `/api/v1/grupos/${group.id}/balances`, ana),
        );
        const [, replies] = await Promise.all([Promise.all(writes), Promise.all(reads)]);
        for (const reply of replies) {
            assert.equal(reply.status, 200);
            assert.equal(
                rows(reply.body).reduce((acc, entry) => acc + (entry.netInCents as number), 0),
                0,
            );
        }
        const debts = await Promise.all(
            Array.from({ length: 10 }, () => app.call("GET", `/api/v1/grupos/${group.id}/deudas`, ana)),
        );
        assert.ok(debts.every((reply) => reply.status === 200));
    });
});

void test("R5: si el guardado de participaciones falla, repartir no deja gasto, participaciones ni saldos", async () => {
    let failing = false;
    await withEntities(
        async (app) => {
            const { ana, repartir, nets, expenseCount } = await household(app);
            assert.equal((await repartir(ana, 100)).status, 201);
            failing = true;
            const reply = await repartir(ana, 999);
            failing = false;
            assert.ok(reply.status >= 400);
            assert.equal(reply.body.participations, undefined);
            assert.equal(await expenseCount(), 1);
            assert.deepEqual(
                (await nets()).map((entry) => entry.netInCents).sort((a, b) => (a as number) - (b as number)),
                [-50, 50],
            );
            const shares = await app.repos.expenseParticipationRepository.list({ page: 1, limit: 50 });
            assert.equal(shares.total, 2);
        },
        (repos) => ({
            expenseParticipationRepository: new Proxy(repos.expenseParticipationRepository, {
                get(target, property) {
                    if (property === "save" && failing) return () => Promise.reject(new Error("save failed"));
                    const value: unknown = Reflect.get(target, property, target);
                    return typeof value === "function"
                        ? (value as (...args: unknown[]) => unknown).bind(target)
                        : value;
                },
            }),
        }),
    );
});

void test("R5: si el delta de saldos falla, repartir revierte el gasto y las participaciones", async () => {
    let failing = false;
    await withEntities(
        async (app) => {
            const { ana, repartir, expenseCount, nets } = await household(app);
            failing = true;
            const reply = await repartir(ana, 100);
            failing = false;
            assert.ok(reply.status >= 400);
            assert.equal(await expenseCount(), 0);
            assert.ok((await nets()).every((entry) => entry.netInCents === 0));
            const shares = await app.repos.expenseParticipationRepository.list({ page: 1, limit: 50 });
            assert.equal(shares.total, 0);
        },
        (repos) => ({
            crossBalanceRepository: new Proxy(repos.crossBalanceRepository, {
                get(target, property) {
                    if (property === "applyDeltas" && failing) return () => Promise.reject(new Error("delta failed"));
                    const value: unknown = Reflect.get(target, property, target);
                    return typeof value === "function"
                        ? (value as (...args: unknown[]) => unknown).bind(target)
                        : value;
                },
            }),
        }),
    );
});
