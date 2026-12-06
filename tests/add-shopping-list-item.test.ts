import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { ShoppingListStatus, UserRole } from "../src/domain/enums.js";
import {
    DomainValidationError,
    ForbiddenError,
    NotFoundError,
    ShoppingListNotOpenError,
} from "../src/domain/errors.js";
import {
    ADMIN_ID,
    GROUP_ID,
    MEMBER_ID,
    OUTSIDER_ID,
    READER_ID,
    around,
    ctx,
    shoppingListWorld,
} from "./support/shopping-list-world.js";

const PAGE = { page: 1, limit: 50 } as const;

void test("R5, R10, R13: el alta guarda el item con valores por defecto y emite el evento al final", async () => {
    const calls: string[] = [];
    const world = await shoppingListWorld({
        shoppingLists: (inner) =>
            around(inner, {
                saveItem: (target, saved) => {
                    calls.push("item.save");
                    return target.saveItem(saved);
                },
            }),
        events: (inner) =>
            around(inner, {
                append: (target, event) => {
                    calls.push("event");
                    return target.append(event);
                },
            }),
    });
    const list = await world.create(ctx(ADMIN_ID));
    calls.length = 0;
    const item = await world.addItem(ctx(MEMBER_ID), list.id, { name: "  Leche  " });
    assert.deepEqual(calls, ["item.save", "event"]);
    assert.equal(item.name, "Leche");
    assert.equal(item.quantity, 1);
    assert.equal(item.estimatedPriceInCents, null);
    assert.equal(item.addedBy, MEMBER_ID);
    assert.equal(item.listId, list.id);
    assert.equal(item.groupId, GROUP_ID);
    assert.equal(item.isPurchased, false);
    assert.deepEqual((await world.repos.shoppingListRepository.findItem(item.id))?.toProps(), item.toProps());

    const events = await world.events();
    const { event } = events[events.length - 1];
    assert.equal(event.type, DomainEventType.SHOPPING_LIST_ITEM_ADDED);
    assert.equal(event.actorId, MEMBER_ID);
    assert.deepEqual(event.payload, { listId: list.id, itemId: item.id });
    assert.equal((event.after as { id: string }).id, list.id);
});

void test("R5: cantidad y precio estimado se conservan", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(ADMIN_ID));
    const item = await world.addItem(ctx(ADMIN_ID), list.id, { quantity: 9999, estimatedPriceInCents: 1250 });
    assert.equal(item.quantity, 9999);
    assert.equal(item.estimatedPriceInCents, 1250);
});

void test("R7: el lector, el ajeno y un id inexistente reciben 403; el administrador global con id fantasma 404", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(ADMIN_ID));
    for (const actor of [READER_ID, OUTSIDER_ID]) {
        await assert.rejects(world.addItem(ctx(actor), list.id), ForbiddenError, actor);
    }
    await assert.rejects(world.addItem(ctx(MEMBER_ID), world.newId()), ForbiddenError);
    await assert.rejects(world.addItem(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), world.newId()), NotFoundError);
    const created = await world.addItem(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), list.id);
    assert.equal(created.addedBy, OUTSIDER_ID);
    const page = await world.listItems.execute({ context: ctx(ADMIN_ID), listId: list.id, query: PAGE });
    assert.equal(page.total, 1);
});

void test("R6: una lista PURCHASED o CANCELLED es 409 sin escrituras", async () => {
    const world = await shoppingListWorld();
    for (const finish of ["close", "cancel"] as const) {
        const list = await world.create(ctx(ADMIN_ID));
        const stored = await world.repos.shoppingListRepository.findById(list.id);
        assert.ok(stored);
        stored[finish]();
        await world.repos.shoppingListRepository.save(stored);
        const before = (await world.events()).length;
        await assert.rejects(world.addItem(ctx(ADMIN_ID), list.id), ShoppingListNotOpenError);
        assert.equal((await world.repos.shoppingListRepository.summarize([list.id])).get(list.id)?.itemCount, 0);
        assert.equal((await world.events()).length, before);
    }
    assert.equal(ShoppingListStatus.CANCELLED, "CANCELLED");
});

void test("R6: datos invalidos son DomainValidationError sin escrituras", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(ADMIN_ID));
    for (const overrides of [{ name: " " }, { quantity: 0 }, { quantity: 1.5 }, { estimatedPriceInCents: 0 }]) {
        await assert.rejects(world.addItem(ctx(ADMIN_ID), list.id, overrides), DomainValidationError);
    }
    assert.equal((await world.repos.shoppingListRepository.summarize([list.id])).get(list.id)?.itemCount, 0);
});

void test("R10: el hogar se bloquea antes de releer la lista", async () => {
    const calls: string[] = [];
    const world = await shoppingListWorld({
        shoppingLists: (inner) =>
            around(inner, {
                findById: (target, id) => {
                    calls.push("list.findById");
                    return target.findById(id);
                },
            }),
    });
    const list = await world.create(ctx(ADMIN_ID));
    const groups = world.repos.groupRepository;
    const original = groups.lockForUpdate.bind(groups);
    groups.lockForUpdate = (id) => {
        calls.push("lock");
        return original(id);
    };
    calls.length = 0;
    await world.addItem(ctx(ADMIN_ID), list.id);
    assert.deepEqual(calls, ["list.findById", "lock", "list.findById"]);
});

void test("R10: si falla el guardado del item o el evento no queda item ni evento y se propaga el error original", async () => {
    const failingSave = await shoppingListWorld({
        shoppingLists: (inner) => around(inner, { saveItem: () => Promise.reject(new Error("save falla")) }),
    });
    const listA = await failingSave.create(ctx(ADMIN_ID));
    const eventsBefore = (await failingSave.events()).length;
    await assert.rejects(failingSave.addItem(ctx(ADMIN_ID), listA.id), /save falla/);
    assert.equal((await failingSave.events()).length, eventsBefore);

    let failEvents = false;
    const failingEvent = await shoppingListWorld({
        events: (inner) =>
            around(inner, {
                append: (target, event) =>
                    failEvents ? Promise.reject(new Error("evento falla")) : target.append(event),
            }),
    });
    const listB = await failingEvent.create(ctx(ADMIN_ID));
    failEvents = true;
    await assert.rejects(failingEvent.addItem(ctx(ADMIN_ID), listB.id), /evento falla/);
    assert.equal((await failingEvent.repos.shoppingListRepository.summarize([listB.id])).get(listB.id)?.itemCount, 0);
});
