import { GroupRole } from "../src/domain/enums.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType, aggregateOf } from "../src/domain/domain-event-types.js";
import { allEvents } from "./support/audit-log.js";
import { rows } from "./support/entities-support.js";
import { withShoppingListWorld } from "./support/shopping-list-http.js";
import type { ShoppingListHttpWorld } from "./support/shopping-list-http.js";

const SECRET = /password|hash|token|secret|email/i;

const eventsOf = async (world: ShoppingListHttpWorld) =>
    (await allEvents(world.app.repos.eventRepository)).map((stored) => stored.event);

void test("R13: cada operacion emite un unico evento shopping_list.* en el hogar con la lista como agregado", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList({}, world.beto)).id);
        const item = await world.item(id, { name: "Leche" }, world.carla);
        await world.purchase(world.beto, id, String(item.id), { priceInCents: 2500 });
        const events = await eventsOf(world);
        assert.deepEqual(
            events.map((event) => event.type),
            [
                DomainEventType.SHOPPING_LIST_CREATED,
                DomainEventType.SHOPPING_LIST_ITEM_ADDED,
                DomainEventType.SHOPPING_LIST_ITEM_PURCHASED,
            ],
        );
        for (const event of events) {
            assert.equal(event.aggregateId, id);
            assert.equal(event.groupId, world.group.id);
            assert.equal(aggregateOf(event.type), "shopping_list");
            assert.equal((event.after as { id: string }).id, id);
        }
        assert.equal(events[0].before, null);
        assert.equal(events[0].actorId, world.beto.user.id);
        assert.deepEqual(events[0].payload, { name: "Super" });
        assert.equal(events[1].actorId, world.carla.user.id);
        assert.deepEqual(events[1].payload, { listId: id, itemId: item.id });
        assert.equal(events[2].actorId, world.beto.user.id);
        assert.deepEqual(events[2].payload, { listId: id, itemId: item.id, priceInCents: 2500 });
    });
});

void test("R13: GET /eventos?agregado=shopping_list y GET /bitacora?accion=... listan lo emitido con visibilidad por hogar", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const item = await world.item(id);
        await world.purchase(world.ana, id, String(item.id), { priceInCents: 10 });
        const path = `/api/v1/eventos?agregado=shopping_list&grupo=${world.group.id}&sortBy=sequence&order=asc`;
        const member = await app.call("GET", path, world.beto);
        assert.deepEqual(
            rows(member.body).map((row) => row.type),
            ["shopping_list.created", "shopping_list.item_added", "shopping_list.item_purchased"],
        );
        assert.equal((await app.call("GET", path, world.ajeno)).status, 403);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: world.group.id, userId: world.admin.user.id, role: GroupRole.READER }),
        );
        const audit = await app.call("GET", "/api/v1/bitacora?accion=shopping_list.item_purchased", world.admin);
        assert.deepEqual(
            rows(audit.body).map((row) => row.action),
            ["shopping_list.item_purchased"],
        );
        const stranger = await app.call("GET", "/api/v1/eventos?agregado=shopping_list", world.ajeno);
        assert.equal(rows(stranger.body).length, 0);
    });
});

void test("R13: los eventos y la bitacora no llevan claves sensibles", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const item = await world.item(id);
        await world.purchase(world.ana, id, String(item.id), { priceInCents: 10 });
        const viaEvents = await app.call(
            "GET",
            `/api/v1/eventos?agregado=shopping_list&grupo=${world.group.id}`,
            world.carla,
        );
        const audit = await app.call("GET", "/api/v1/bitacora?accion=shopping_list.created", world.admin);
        const text = JSON.stringify([viaEvents.body, audit.body, await eventsOf(world)]);
        assert.ok(!SECRET.test(text));
    });
});

void test("R13: los rechazos no emiten eventos y el resumen del hogar no cambia", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const summaryPath = `/api/v1/grupos/${world.group.id}/resumen`;
        const before = await app.call("GET", summaryPath, world.ana);
        const count = (await eventsOf(world)).length;
        assert.equal((await world.purchase(world.lector, id, item, { priceInCents: 1 })).status, 403);
        assert.equal((await world.purchase(world.beto, id, item, { priceInCents: 0 })).status, 400);
        assert.equal((await world.addItem(world.lector, id, { name: "x" })).status, 403);
        assert.equal((await world.create(world.lector)).status, 403);
        assert.equal((await eventsOf(world)).length, count);
        await world.purchase(world.beto, id, item, { priceInCents: 50 });
        assert.equal((await world.purchase(world.beto, id, item, { priceInCents: 60 })).status, 409);
        assert.equal((await eventsOf(world)).length, count + 1);
        const after = await app.call("GET", summaryPath, world.ana);
        assert.equal(after.status, before.status);
        assert.deepEqual(after.body, before.body);
    });
});
