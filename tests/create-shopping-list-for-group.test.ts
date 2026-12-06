import { test } from "node:test";
import assert from "node:assert/strict";
import { shoppingListSnapshot } from "../src/application/event-snapshots.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { ShoppingListStatus, UserRole } from "../src/domain/enums.js";
import { DomainValidationError, ForbiddenError, UnprocessableEntityError } from "../src/domain/errors.js";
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

void test("R1, R4, R13: el alta guarda la lista OPEN con createdBy y emite shopping_list.created al final", async () => {
    const calls: string[] = [];
    const world = await shoppingListWorld({
        shoppingLists: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("list.save");
                    return target.save(saved);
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
    const list = await world.create(ctx(MEMBER_ID), { name: "  Super  " });
    assert.deepEqual(calls, ["list.save", "event"]);
    assert.equal(list.name, "Super");
    assert.equal(list.currentStatus, ShoppingListStatus.OPEN);
    assert.equal(list.createdBy, MEMBER_ID);
    assert.equal(list.groupId, GROUP_ID);
    assert.deepEqual((await world.repos.shoppingListRepository.findById(list.id))?.toProps(), list.toProps());

    const [{ event }] = await world.events();
    assert.equal(event.type, DomainEventType.SHOPPING_LIST_CREATED);
    assert.equal(event.groupId, GROUP_ID);
    assert.equal(event.actorId, MEMBER_ID);
    assert.equal(event.before, null);
    assert.deepEqual(event.after, shoppingListSnapshot(list));
    assert.deepEqual(event.payload, { name: "Super" });
});

void test("R13: shoppingListSnapshot expone solo la lista blanca de campos", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(ADMIN_ID));
    assert.deepEqual(Object.keys(shoppingListSnapshot(list)).sort(), [
        "createdAt",
        "createdBy",
        "groupId",
        "id",
        "name",
        "status",
        "updatedAt",
    ]);
});

void test("R2: el administrador del hogar, cualquier miembro no lector y el administrador global pueden crear", async () => {
    const world = await shoppingListWorld();
    for (const actor of [ctx(ADMIN_ID), ctx(MEMBER_ID), ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN)]) {
        const list = await world.create(actor);
        assert.equal(list.createdBy, actor.ownerUserId);
    }
});

void test("R2: el lector del hogar y el ajeno reciben 403 sin escrituras, exista o no el hogar", async () => {
    const world = await shoppingListWorld();
    for (const actor of [READER_ID, OUTSIDER_ID]) {
        await assert.rejects(world.create(ctx(actor)), ForbiddenError, actor);
        await assert.rejects(world.create(ctx(actor), { groupId: world.newId() }), ForbiddenError, actor);
    }
    assert.deepEqual(await world.repos.shoppingListRepository.findByGroup(GROUP_ID), []);
    assert.equal((await world.events()).length, 0);
});

void test("R2: un hogar inexistente es 422 para el administrador global", async () => {
    const world = await shoppingListWorld();
    await assert.rejects(
        world.create(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), { groupId: world.newId() }),
        UnprocessableEntityError,
    );
});

void test("R3: un nombre invalido es DomainValidationError sin escrituras", async () => {
    const world = await shoppingListWorld();
    await assert.rejects(world.create(ctx(ADMIN_ID), { name: "  " }), DomainValidationError);
    await assert.rejects(world.create(ctx(ADMIN_ID), { name: "x".repeat(121) }), DomainValidationError);
    assert.deepEqual(await world.repos.shoppingListRepository.findByGroup(GROUP_ID), []);
});

void test("R4: si falla el guardado o el evento no queda lista ni evento y se propaga el error original", async () => {
    const failingSave = await shoppingListWorld({
        shoppingLists: (inner) => around(inner, { save: () => Promise.reject(new Error("save falla")) }),
    });
    await assert.rejects(failingSave.create(ctx(ADMIN_ID)), /save falla/);
    assert.deepEqual(await failingSave.repos.shoppingListRepository.findByGroup(GROUP_ID), []);

    const failingEvent = await shoppingListWorld({
        events: (inner) => around(inner, { append: () => Promise.reject(new Error("evento falla")) }),
    });
    await assert.rejects(failingEvent.create(ctx(ADMIN_ID)), /evento falla/);
    assert.deepEqual(await failingEvent.repos.shoppingListRepository.findByGroup(GROUP_ID), []);
});
