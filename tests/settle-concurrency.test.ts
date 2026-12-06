import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp } from "./support/entities-support.js";

const SETTLE = "/api/v1/liquidaciones/saldar";

async function indebted(app: EntitiesApp, debt = 100) {
    const ana = await app.actor();
    const beto = await app.actor();
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const expense = (amountInCents: number, betoShare: number) =>
        app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId,
            description: "Compra",
            amountInCents,
            split: [
                { userId: ana.user.id, amountInCents: amountInCents - betoShare },
                { userId: beto.user.id, amountInCents: betoShare },
            ],
        });
    assert.equal((await expense(debt * 2, debt)).status, 201);
    const pay = (who: Actor, amountInCents: number) =>
        app.call("POST", SETTLE, who, {
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: ana.user.id,
            amountInCents,
        });
    const balance = async () => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balance`, ana);
        return rows(reply.body).map((entry) => entry.amountInCents as number);
    };
    const settlements = async () =>
        rows((await app.call("GET", `/api/v1/liquidaciones?grupo=${group.id}`, ana)).body).length;
    return { ana, beto, group, expense, pay, balance, settlements };
}

void test("R7: dos pagos simultaneos de 100 sobre 100 dan un 201, un 409, saldo 0 y una liquidacion", async () => {
    await withEntities(async (app) => {
        const { beto, pay, balance, settlements } = await indebted(app);
        const replies = await Promise.all([pay(beto, 100), pay(beto, 100)]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
        assert.deepEqual(await balance(), []);
        assert.equal(await settlements(), 1);
    });
});

void test("R7: varios pagos simultaneos que juntos exceden la deuda aceptan solo los que caben", async () => {
    await withEntities(async (app) => {
        const { beto, pay, balance, settlements } = await indebted(app);
        const replies = await Promise.all(Array.from({ length: 6 }, () => pay(beto, 40)));
        const statuses = replies.map((reply) => reply.status);
        assert.equal(statuses.filter((status) => status === 201).length, 2);
        assert.equal(statuses.filter((status) => status === 409).length, 4);
        assert.deepEqual(await balance(), [20]);
        assert.equal(await settlements(), 2);
    });
});

void test("R7: dos pagos de 40 sobre 100 se aplican ambos y dejan 20", async () => {
    await withEntities(async (app) => {
        const { beto, pay, balance } = await indebted(app);
        const replies = await Promise.all([pay(beto, 40), pay(beto, 40)]);
        assert.deepEqual(
            replies.map((reply) => reply.status),
            [201, 201],
        );
        assert.deepEqual(replies.map((reply) => reply.body.remainingInCents).sort(), [20, 60]);
        assert.deepEqual(await balance(), [20]);
    });
});

void test("R7: saldar concurrente con un gasto del mismo hogar termina y el saldo es la suma exacta", async () => {
    await withEntities(async (app) => {
        const { beto, expense, pay, balance } = await indebted(app);
        const [paid, spent] = await Promise.all([pay(beto, 30), expense(100, 50)]);
        assert.equal(paid.status, 201);
        assert.equal(spent.status, 201);
        assert.deepEqual(await balance(), [120]);
    });
});

void test("R8: si el guardado de la liquidacion falla tras el delta, HTTP no deja saldo ni liquidacion", async () => {
    let failing = false;
    await withEntities(
        async (app) => {
            const { beto, pay, balance, settlements } = await indebted(app);
            failing = true;
            const reply = await pay(beto, 40);
            failing = false;
            assert.ok(reply.status >= 400);
            assert.deepEqual(await balance(), [100]);
            assert.equal(await settlements(), 0);
        },
        (repos) => ({
            settlementRepository: new Proxy(repos.settlementRepository, {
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
