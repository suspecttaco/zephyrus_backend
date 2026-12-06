import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType, aggregateOf } from "../src/domain/domain-event-types.js";
import { allEvents } from "./support/audit-log.js";
import { withLoanWorld } from "./support/loan-http.js";
import type { LoanHttpWorld } from "./support/loan-http.js";

const SECRET = /password|hash|token|secret|email/i;

const eventsOf = async (world: LoanHttpWorld) =>
    (await allEvents(world.app.repos.eventRepository)).map((stored) => stored.event);

void test("R14: cada operacion emite un unico evento loan.* en el hogar con el agregado loan", async () => {
    await withLoanWorld(async (world) => {
        const created = await world.loan({ amountInCents: 5000 });
        const id = String(created.id);
        await world.pay(world.carla, id, 1500);
        await world.liquidate(world.beto, id);
        const events = await eventsOf(world);
        assert.deepEqual(
            events.map((event) => event.type),
            [DomainEventType.LOAN_REGISTERED, DomainEventType.LOAN_PAYMENT_REGISTERED, DomainEventType.LOAN_LIQUIDATED],
        );
        for (const event of events) {
            assert.equal(event.aggregateId, id);
            assert.equal(event.groupId, world.group.id);
            assert.equal(aggregateOf(event.type), "loan");
        }
        assert.equal(events[0].before, null);
        assert.equal(events[0].after?.remainingInCents, 5000);
        assert.equal(events[1].payload.amountInCents, 1500);
        assert.equal(events[1].payload.remainingInCents, 3500);
        assert.equal(events[2].payload.amountInCents, 3500);
        assert.equal(events[2].before?.remainingInCents, 3500);
        assert.equal(events[2].after?.remainingInCents, 0);
    });
});

void test("R14: los eventos no llevan claves sensibles y los rechazos no emiten nada", async () => {
    await withLoanWorld(async (world) => {
        const id = String((await world.loan({ amountInCents: 100 })).id);
        const before = (await eventsOf(world)).length;
        assert.equal((await world.pay(world.carla, id, 101)).status, 409);
        assert.equal((await world.pay(world.lector, id, 10)).status, 403);
        assert.equal((await world.create(world.beto, { amountInCents: 0 })).status, 400);
        assert.equal((await eventsOf(world)).length, before);
        const keys = JSON.stringify(await eventsOf(world));
        assert.ok(!SECRET.test(keys));
    });
});
