import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { LOANS, loanHttpWorld, withLoanWorld } from "./support/loan-http.js";
import type { LoanHttpWorld } from "./support/loan-http.js";
import { around } from "./support/loan-world.js";

const entry = (debtor: { user: { id: string } }, creditor: { user: { id: string } }, amountInCents: number) => ({
    debtorId: debtor.user.id,
    creditorId: creditor.user.id,
    amountInCents,
});

async function netOf(world: LoanHttpWorld, who: { user: { id: string } }): Promise<number> {
    return (await world.nets()).get(who.user.id) ?? 0;
}

async function sumOfNets(world: LoanHttpWorld): Promise<number> {
    return [...(await world.nets()).values()].reduce((total, net) => total + net, 0);
}

void test("R9: registrar, abonar y liquidar se reflejan en /balance, /balances y /deudas", async () => {
    await withLoanWorld(async (world) => {
        assert.deepEqual(await world.balance(), []);
        const id = String((await world.loan({ amountInCents: 10000 })).id);

        assert.deepEqual(await world.balance(), [entry(world.carla, world.beto, 10000)]);
        assert.equal(await netOf(world, world.beto), 10000);
        assert.equal(await netOf(world, world.carla), -10000);
        assert.deepEqual(await world.debts(), [entry(world.carla, world.beto, 10000)]);
        assert.equal(await sumOfNets(world), 0);

        assert.equal((await world.pay(world.carla, id, 4000)).status, 201);
        assert.deepEqual(await world.balance(), [entry(world.carla, world.beto, 6000)]);
        assert.equal(await netOf(world, world.beto), 6000);
        assert.deepEqual(await world.debts(), [entry(world.carla, world.beto, 6000)]);

        assert.equal((await world.liquidate(world.beto, id)).status, 200);
        assert.deepEqual(await world.balance(), []);
        assert.equal(await netOf(world, world.beto), 0);
        assert.equal(await netOf(world, world.carla), 0);
        assert.deepEqual(await world.debts(), []);
        assert.equal(await sumOfNets(world), 0);
    });
});

void test("R9: un abono total deja el balance vacio igual que liquidar", async () => {
    await withLoanWorld(async (world) => {
        const id = String((await world.loan({ amountInCents: 700 })).id);
        assert.equal((await world.pay(world.carla, id, 700)).status, 201);
        assert.deepEqual(await world.balance(), []);
        assert.deepEqual(await world.debts(), []);
    });
});

void test("R9: un prestamo y un gasto entre el mismo par se compensan en una sola fila", async () => {
    await withLoanWorld(async (world, app) => {
        await world.loan({ amountInCents: 10000 });
        const expense = await app.call("POST", "/api/v1/gastos", world.carla, {
            groupId: world.group.id,
            categoryId: await app.firstCategoryId(),
            description: "Super",
            amountInCents: 10000,
            split: [
                { userId: world.carla.user.id, amountInCents: 5000 },
                { userId: world.beto.user.id, amountInCents: 5000 },
            ],
        });
        assert.equal(expense.status, 201);
        assert.deepEqual(await world.balance(), [entry(world.carla, world.beto, 5000)]);
        assert.equal(await netOf(world, world.beto), 5000);
        assert.equal(await sumOfNets(world), 0);
    });
});

void test("R9, D3: prestamo mas saldar parcial: liquidar despues revierte el total y puede invertir el par (limite documentado)", async () => {
    await withLoanWorld(async (world, app) => {
        const id = String((await world.loan({ amountInCents: 10000 })).id);
        const settled = await app.call("POST", "/api/v1/liquidaciones/saldar", world.carla, {
            groupId: world.group.id,
            fromUserId: world.carla.user.id,
            toUserId: world.beto.user.id,
            amountInCents: 4000,
        });
        assert.equal(settled.status, 201);
        assert.deepEqual(await world.balance(), [entry(world.carla, world.beto, 6000)]);

        assert.equal((await world.liquidate(world.beto, id)).status, 200);
        assert.deepEqual(await world.balance(), [entry(world.beto, world.carla, 4000)]);
        assert.equal(await sumOfNets(world), 0);
    });
});

void test("R9: los hogares distintos no se mezclan", async () => {
    await withLoanWorld(async (world, app) => {
        await world.loan({ amountInCents: 1000 });
        const other = await app.seedGroup(world.ajeno.user, [[world.lector.user, GroupRole.MEMBER]]);
        const foreign = await app.call("POST", LOANS, world.ajeno, {
            groupId: other.id,
            lenderId: world.ajeno.user.id,
            borrowerId: world.lector.user.id,
            amountInCents: 9000,
            description: "otro hogar",
        });
        assert.equal(foreign.status, 201);
        assert.deepEqual(await world.balance(), [entry(world.carla, world.beto, 1000)]);
        const theirs = await app.call("GET", `/api/v1/grupos/${other.id}/balance`, world.ajeno);
        assert.deepEqual(rows(theirs.body), [entry(world.lector, world.ajeno, 9000)]);
    });
});

void test("R5, R24: un fallo de persistencia en el alta o en el abono responde error y deja el balance como antes", async () => {
    let failEvents = false;
    let failPayments = false;
    const injected = new Error("falla inyectada");
    await withLoanWorld(
        async (world) => {
            failEvents = true;
            const lost = await world.create(world.beto);
            assert.equal(lost.status, 500);
            failEvents = false;
            assert.deepEqual(await world.balance(), []);
            assert.equal((await world.list(world.ana)).body.total, 0);

            const id = String((await world.loan({ amountInCents: 1000 })).id);
            failPayments = true;
            assert.equal((await world.pay(world.carla, id, 300)).status, 500);
            assert.equal((await world.liquidate(world.beto, id)).status, 500);
            failPayments = false;
            assert.deepEqual(await world.balance(), [entry(world.carla, world.beto, 1000)]);
            const detail = (await world.get(world.beto, id)).body;
            assert.equal(detail.remainingInCents, 1000);
            assert.equal(detail.status, "ACTIVE");
            assert.equal((await world.payments(world.beto, id)).body.total, 0);
        },
        (repos) => ({
            eventRepository: around(repos.eventRepository, {
                append: (target, event) => (failEvents ? Promise.reject(injected) : target.append(event)),
            }),
            loanPaymentRepository: around(repos.loanPaymentRepository, {
                save: (target, payment) => (failPayments ? Promise.reject(injected) : target.save(payment)),
            }),
        }),
    );
});

void test("R12: un prestamo, cada abono y la liquidacion invalidan el reporte cacheado del hogar", async () => {
    await withCachedApp({ redis: true, withOutcomes: true }, async (app) => {
        const world = await loanHttpWorld(app);
        const report = () => app.call("GET", `/api/v1/reportes/balance?grupo=${world.group.id}&mes=2026-11`, world.ana);
        const owed = (reply: { body: Body }): unknown => ((reply.body.data as Body).household as Body).totalOwedInCents;
        const warm = async (): Promise<void> => {
            const first = await report();
            assert.equal(first.status, 200);
            assert.equal((await report()).headers.get("x-cache"), "HIT");
        };

        await warm();
        const id = String((await world.loan({ amountInCents: 10000 })).id);
        const afterCreate = await report();
        assert.equal(afterCreate.headers.get("x-cache"), "MISS");
        assert.equal(owed(afterCreate), 10000);

        await warm();
        assert.equal((await world.pay(world.carla, id, 4000)).status, 201);
        const afterPay = await report();
        assert.equal(afterPay.headers.get("x-cache"), "MISS");
        assert.equal(owed(afterPay), 6000);

        await warm();
        assert.equal((await world.liquidate(world.beto, id)).status, 200);
        const afterLiquidate = await report();
        assert.equal(afterLiquidate.headers.get("x-cache"), "MISS");
        assert.equal(owed(afterLiquidate), 0);

        for (const reply of [await world.get(world.beto, id), await world.list(world.beto)]) {
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.equal(reply.headers.get("x-cache"), null);
        }
    });
});

void test("R9: un hogar inexistente no crea saldos", async () => {
    await withLoanWorld(async (world, app) => {
        const reply = await app.call("POST", LOANS, world.admin, { ...world.loanBody(), groupId: randomUUID() });
        assert.equal(reply.status, 422);
        assert.deepEqual(await world.balance(), []);
    });
});
