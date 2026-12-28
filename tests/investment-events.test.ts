import { GroupRole } from "../src/domain/enums.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType, aggregateOf } from "../src/domain/domain-event-types.js";
import { allEvents } from "./support/audit-log.js";
import { rows } from "./support/entities-support.js";
import { withInvestmentWorld } from "./support/investment-http.js";
import type { InvestmentHttpWorld } from "./support/investment-http.js";

const SECRET = /password|hash|token|secret|email/i;

const eventsOf = async (world: InvestmentHttpWorld) =>
    (await allEvents(world.app.repos.eventRepository)).map((stored) => stored.event);

void test("R14: cada operacion emite un unico evento investment.* en el hogar con el agregado investment", async () => {
    await withInvestmentWorld(async (world) => {
        const created = await world.investment({ expectedReturn: 5 });
        const id = String(created.id);
        const account = await world.account(world.beto, 5000);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 1500 });
        await world.registerReturn(world.ana, id, { amountInCents: -200 });
        const events = await eventsOf(world);
        assert.deepEqual(
            events.map((event) => event.type),
            [
                DomainEventType.INVESTMENT_CREATED,
                DomainEventType.INVESTMENT_CONTRIBUTION_REGISTERED,
                DomainEventType.INVESTMENT_RETURN_REGISTERED,
            ],
        );
        for (const event of events) {
            assert.equal(event.aggregateId, id);
            assert.equal(event.groupId, world.group.id);
            assert.equal(aggregateOf(event.type), "investment");
        }
        assert.equal(events[0].before, null);
        assert.equal(events[0].actorId, world.ana.user.id);
        assert.deepEqual(events[0].payload, { name: "Fondo", expectedReturn: 5 });
        assert.equal(events[1].actorId, world.beto.user.id);
        assert.deepEqual(events[1].payload, {
            contributionId: events[1].payload.contributionId,
            amountInCents: 1500,
            investedInCents: 1500,
        });
        assert.equal(events[1].before?.investedInCents, 0);
        assert.equal(events[1].after?.investedInCents, 1500);
        assert.equal(events[2].payload.amountInCents, -200);
        assert.equal(events[2].payload.totalReturnInCents, -200);
        assert.equal(events[2].before?.totalReturnInCents, 0);
        assert.equal(events[2].after?.totalReturnInCents, -200);
    });
});

void test("R14, R7: los eventos y la bitacora no llevan cuenta, movimiento, saldos ni claves sensibles", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 5000);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 });
        await world.registerReturn(world.ana, id, { amountInCents: 10 });
        const movement = (await app.repos.movementRepository.findByAccount(account.id))[0];

        const viaEvents = await app.call(
            "GET",
            `/api/v1/eventos?agregado=investment&grupo=${world.group.id}`,
            world.carla,
        );
        assert.equal(viaEvents.status, 200);
        const admin = await app.call("GET", "/api/v1/bitacora?accion=investment.contribution_registered", world.admin);
        assert.equal(admin.status, 200);
        const text = JSON.stringify([viaEvents.body, admin.body, await eventsOf(world)]);
        for (const forbidden of [account.id, movement.id, "accountId", "balanceInCents", "movementId"]) {
            assert.ok(!text.includes(forbidden), forbidden);
        }
        assert.ok(!SECRET.test(text));
    });
});

void test("R14: GET /eventos?agregado=investment y GET /bitacora?accion=... listan lo emitido con visibilidad por hogar", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        await world.registerReturn(world.ana, id, { amountInCents: 10 });
        const path = `/api/v1/eventos?agregado=investment&grupo=${world.group.id}&sortBy=sequence&order=asc`;
        const member = await app.call("GET", path, world.beto);
        assert.deepEqual(
            rows(member.body).map((row) => row.type),
            ["investment.created", "investment.return_registered"],
        );
        assert.equal((await app.call("GET", path, world.ajeno)).status, 403);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: world.group.id, userId: world.admin.user.id, role: GroupRole.READER }),
        );
        const audit = await app.call("GET", "/api/v1/bitacora?accion=investment.return_registered", world.admin);
        assert.deepEqual(
            rows(audit.body).map((row) => row.action),
            ["investment.return_registered"],
        );
    });
});

void test("R14: los rechazos no emiten eventos y el resumen del hogar no cambia", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 100);
        const summaryPath = `/api/v1/grupos/${world.group.id}/resumen`;
        const before = await app.call("GET", summaryPath, world.ana);
        const count = (await eventsOf(world)).length;
        assert.equal(
            (await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 101 })).status,
            409,
        );
        assert.equal((await world.registerReturn(world.beto, id, { amountInCents: 1 })).status, 403);
        assert.equal((await world.create(world.lector)).status, 403);
        assert.equal((await eventsOf(world)).length, count);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 50 });
        await world.registerReturn(world.ana, id, { amountInCents: 5 });
        const after = await app.call("GET", summaryPath, world.ana);
        assert.equal(after.status, before.status);
        assert.deepEqual(after.body, before.body);
    });
});
