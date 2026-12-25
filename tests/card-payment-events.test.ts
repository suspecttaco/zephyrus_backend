import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";

const EVENTS = "/api/v1/eventos?agregado=movement";

void test("R12: un pago emite un unico movement.created con la cuenta de destino, actor dueno y groupId nulo", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const card = await world.card();
        const debit = await world.debit();
        const reply = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 4_000 });
        assert.equal(reply.status, 201);
        const id = (reply.body.payment as Body).id;

        const events = rows((await app.call("GET", EVENTS, world.ana)).body);
        assert.equal(events.length, 1);
        const [event] = events;
        assert.deepEqual(
            [event.type, event.aggregate, event.aggregateId, event.actorId, event.groupId],
            [DomainEventType.MOVEMENT_CREATED, "movement", id, world.ana.user.id, null],
        );
        assert.deepEqual(event.payload, {
            accountId: debit.id,
            type: "TRANSFER",
            amountInCents: 4_000,
            destinationAccountId: card.id,
        });
        const stored = (await app.repos.eventRepository.readAfter(0, 100)).map((entry) => entry.event);
        assert.equal(stored.length, 1);
        assert.equal(stored[0].after?.description, "Pago de tarjeta: Visa");
    });
});

void test("R12: un pago rechazado no deja evento y el administrador global y otros usuarios no ven los eventos", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const card = await world.card(world.ana, 1_000);
        const debit = await world.debit();
        const rejected = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 2_000 });
        assert.equal(rejected.status, 409);
        assert.equal((await app.call("GET", EVENTS, world.ana)).body.total, 0);

        assert.equal(
            (await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 500 })).status,
            201,
        );
        for (const who of [world.beto, world.lector, world.admin]) {
            const reply = await app.call("GET", EVENTS, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
        }
        assert.equal((await app.call("GET", EVENTS, world.ana)).body.total, 1);
    });
});
