import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

const EVENTS = "/api/v1/eventos?agregado=recurring_payment";
const SNAPSHOT_KEYS = [
    "accountId",
    "amountInCents",
    "category",
    "frequency",
    "id",
    "name",
    "payDay",
    "payMonth",
    "processingDays",
    "startDate",
];

void test("R12: el ciclo de vida emite tres eventos con actor dueno y groupId nulo, visibles en /eventos para su autor", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const id = String((await world.payment(world.ana, paymentBody(accountId))).id);
        await world.put(world.ana, id, paymentBody(accountId, { name: "Fibra" }));
        await world.remove(world.ana, id);

        const reply = await app.call("GET", `${EVENTS}&limit=100`, world.ana);
        assert.equal(reply.status, 200);
        const events = rows(reply.body).reverse();
        assert.deepEqual(
            events.map((event) => event.type),
            ["recurring_payment.created", "recurring_payment.updated", "recurring_payment.deleted"],
        );
        for (const event of events) {
            assert.equal(event.aggregate, "recurring_payment");
            assert.equal(event.aggregateId, id);
            assert.equal(event.actorId, world.ana.user.id);
            assert.equal(event.groupId, null);
        }
    });
});

void test("R12: las instantaneas solo llevan la lista blanca del pago", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const id = String((await world.payment(world.ana, paymentBody(accountId))).id);
        await world.put(world.ana, id, paymentBody(accountId, { name: "Fibra" }));
        const events = await app.repos.eventRepository.readAfter(0, 100);
        const own = events.filter(({ event }) => event.aggregate === "recurring_payment");
        assert.equal(own.length, 2);
        for (const { event } of own) {
            for (const state of [event.before, event.after]) {
                if (state !== null) assert.deepEqual(Object.keys(state).sort(), SNAPSHOT_KEYS);
            }
        }
    });
});

void test("R12: otro usuario y el administrador global no ven eventos ni bitacora de pagos ajenos", async () => {
    await withRecurringWorld(async (world, app) => {
        const id = String((await world.payment(world.ana, paymentBody(await world.account(world.ana)))).id);
        assert.equal((await app.call("GET", EVENTS, world.ana)).body.total, 1);
        for (const who of [world.beto, world.lectorGlobal, world.admin]) {
            const reply = await app.call("GET", EVENTS, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
            assert.equal((await app.call("GET", `/api/v1/eventos?agregadoId=${id}`, who)).body.total, 0);
        }
        for (const query of ["entidad=recurring_payment", `entidadId=${id}`]) {
            const viaHttp = await app.call("GET", `/api/v1/audit-logs?${query}`, world.admin);
            assert.equal(viaHttp.status, 200);
            assert.equal(viaHttp.body.total, 0, query);
        }
    });
});

void test("R12: un fallo del sink revierte la operacion y no deja evento", async () => {
    let failing = false;
    await withRecurringWorld(
        async (world, app) => {
            const original = console.error;
            console.error = () => undefined;
            try {
                const accountId = await world.account(world.ana);
                const id = String((await world.payment(world.ana, paymentBody(accountId))).id);
                const before = (await app.repos.eventRepository.readAfter(0, 100)).length;
                failing = true;
                assert.equal((await world.create(world.ana, paymentBody(accountId))).status, 500);
                assert.equal((await world.put(world.ana, id, paymentBody(accountId, { name: "Otro" }))).status, 500);
                assert.equal((await world.remove(world.ana, id)).status, 500);
                failing = false;
                assert.equal((await world.list(world.ana)).body.total, 1);
                assert.equal((await world.get(world.ana, id)).body.name, "Internet");
                assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, before);
            } finally {
                console.error = original;
            }
        },
        { eventSinks: [{ onRecorded: () => (failing ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }] },
    );
});
