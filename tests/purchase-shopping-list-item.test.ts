import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementType, UserRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import {
    DomainValidationError,
    ForbiddenError,
    NotFoundError,
    ShoppingListItemAlreadyPurchasedError,
    ShoppingListNotOpenError,
} from "../src/domain/errors.js";
import {
    ADMIN_ID,
    MEMBER2_ID,
    MEMBER_ID,
    OUTSIDER_ID,
    READER_ID,
    around,
    ctx,
    shoppingListWorld,
} from "./support/shopping-list-world.js";

async function listWithItem(world: Awaited<ReturnType<typeof shoppingListWorld>>) {
    const list = await world.create(ctx(ADMIN_ID));
    const item = await world.addItem(ctx(ADMIN_ID), list.id);
    return { list, item };
}

void test("R8, R13: la compra guarda precio, comprador y fecha y emite el evento al final con priceInCents", async () => {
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
    const { list, item } = await listWithItem(world);
    calls.length = 0;
    const bought = await world.purchase(ctx(MEMBER_ID), list.id, item.id, 2599);
    assert.deepEqual(calls, ["item.save", "event"]);
    assert.equal(bought.isPurchased, true);
    assert.equal(bought.purchasedByUserId, MEMBER_ID);
    assert.equal(bought.purchasedPriceInCents, 2599);
    assert.ok(bought.purchasedAt);
    const stored = await world.repos.shoppingListRepository.findItem(item.id);
    assert.deepEqual(stored?.toProps(), bought.toProps());

    const events = await world.events();
    const { event } = events[events.length - 1];
    assert.equal(event.type, DomainEventType.SHOPPING_LIST_ITEM_PURCHASED);
    assert.equal(event.actorId, MEMBER_ID);
    assert.deepEqual(event.payload, { listId: list.id, itemId: item.id, priceInCents: 2599 });
});

void test("R9: la segunda compra es 409 y no sobrescribe precio ni comprador", async () => {
    const world = await shoppingListWorld();
    const { list, item } = await listWithItem(world);
    await world.purchase(ctx(MEMBER_ID), list.id, item.id, 100);
    const before = (await world.events()).length;
    await assert.rejects(world.purchase(ctx(MEMBER2_ID), list.id, item.id, 999), ShoppingListItemAlreadyPurchasedError);
    const stored = await world.repos.shoppingListRepository.findItem(item.id);
    assert.ok(stored);
    assert.equal(stored.purchasedPriceInCents, 100);
    assert.equal(stored.purchasedByUserId, MEMBER_ID);
    assert.equal((await world.events()).length, before);
});

void test("R9: un item inexistente, mal formado o de otra lista es 404", async () => {
    const world = await shoppingListWorld();
    const { list } = await listWithItem(world);
    const other = await world.create(ctx(ADMIN_ID), { name: "Otra" });
    const foreign = await world.addItem(ctx(ADMIN_ID), other.id);
    for (const itemId of [world.newId(), "no-es-uuid", foreign.id]) {
        await assert.rejects(world.purchase(ctx(MEMBER_ID), list.id, itemId), NotFoundError, itemId);
    }
    assert.equal((await world.repos.shoppingListRepository.findItem(foreign.id))?.isPurchased, false);
});

void test("R9: una lista no OPEN es 409", async () => {
    const world = await shoppingListWorld();
    const { list, item } = await listWithItem(world);
    const stored = await world.repos.shoppingListRepository.findById(list.id);
    assert.ok(stored);
    stored.close();
    await world.repos.shoppingListRepository.save(stored);
    await assert.rejects(world.purchase(ctx(ADMIN_ID), list.id, item.id), ShoppingListNotOpenError);
    assert.equal((await world.repos.shoppingListRepository.findItem(item.id))?.isPurchased, false);
});

void test("R9: precio invalido es DomainValidationError", async () => {
    const world = await shoppingListWorld();
    const { list, item } = await listWithItem(world);
    for (const price of [0, -1, 1.5]) {
        await assert.rejects(world.purchase(ctx(ADMIN_ID), list.id, item.id, price), DomainValidationError);
    }
    assert.equal((await world.repos.shoppingListRepository.findItem(item.id))?.isPurchased, false);
});

void test("R9: el lector y el ajeno reciben 403, tambien con item inexistente; el administrador global con lista fantasma 404", async () => {
    const world = await shoppingListWorld();
    const { list, item } = await listWithItem(world);
    for (const actor of [READER_ID, OUTSIDER_ID]) {
        await assert.rejects(world.purchase(ctx(actor), list.id, item.id), ForbiddenError, actor);
        await assert.rejects(world.purchase(ctx(actor), list.id, world.newId()), ForbiddenError, actor);
    }
    await assert.rejects(world.purchase(ctx(MEMBER_ID), world.newId(), item.id), ForbiddenError);
    await assert.rejects(
        world.purchase(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), world.newId(), item.id),
        NotFoundError,
    );
    const byAdmin = await world.purchase(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), list.id, item.id, 50);
    assert.equal(byAdmin.purchasedByUserId, OUTSIDER_ID);
});

void test("R10: el hogar se bloquea y la lista se relee antes de buscar el item", async () => {
    const calls: string[] = [];
    const world = await shoppingListWorld({
        shoppingLists: (inner) =>
            around(inner, {
                findById: (target, id) => {
                    calls.push("list.findById");
                    return target.findById(id);
                },
                findItem: (target, id) => {
                    calls.push("item.find");
                    return target.findItem(id);
                },
            }),
    });
    const { list, item } = await listWithItem(world);
    const groups = world.repos.groupRepository;
    const original = groups.lockForUpdate.bind(groups);
    groups.lockForUpdate = (id) => {
        calls.push("lock");
        return original(id);
    };
    calls.length = 0;
    await world.purchase(ctx(ADMIN_ID), list.id, item.id);
    assert.deepEqual(calls, ["list.findById", "lock", "list.findById", "item.find"]);
});

void test("R10: si falla el guardado o el evento la compra se revierte y se propaga el error original", async () => {
    let failSave = false;
    const failingSave = await shoppingListWorld({
        shoppingLists: (inner) =>
            around(inner, {
                saveItem: (target, saved) =>
                    failSave ? Promise.reject(new Error("save falla")) : target.saveItem(saved),
            }),
    });
    const a = await listWithItem(failingSave);
    failSave = true;
    await assert.rejects(failingSave.purchase(ctx(ADMIN_ID), a.list.id, a.item.id), /save falla/);
    assert.equal((await failingSave.repos.shoppingListRepository.findItem(a.item.id))?.isPurchased, false);

    let failEvents = false;
    const failingEvent = await shoppingListWorld({
        events: (inner) =>
            around(inner, {
                append: (target, event) =>
                    failEvents ? Promise.reject(new Error("evento falla")) : target.append(event),
            }),
    });
    const b = await listWithItem(failingEvent);
    failEvents = true;
    await assert.rejects(failingEvent.purchase(ctx(ADMIN_ID), b.list.id, b.item.id), /evento falla/);
    const stored = await failingEvent.repos.shoppingListRepository.findItem(b.item.id);
    assert.ok(stored);
    assert.equal(stored.isPurchased, false);
    assert.equal(stored.purchasedPriceInCents, null);
});

void test("R8: la compra no toca cuentas ni movimientos", async () => {
    const world = await shoppingListWorld();
    const { list, item } = await listWithItem(world);
    const account = Account.create({ id: world.newId(), userId: MEMBER_ID, name: "Cuenta", type: AccountType.DEBIT });
    account.applyMovement(MovementType.INCOME, Money.fromCents(9000));
    await world.repos.accountRepository.save(account);
    await world.purchase(ctx(MEMBER_ID), list.id, item.id, 5000);
    const after = await world.repos.accountRepository.findById(account.id);
    assert.equal(after?.currentBalance.amountInCents, 9000);
    assert.deepEqual(await world.repos.movementRepository.findByAccount(account.id), []);
});
