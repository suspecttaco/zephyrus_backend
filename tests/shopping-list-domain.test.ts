import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateOf, DomainEventType } from "../src/domain/domain-event-types.js";
import { ShoppingList, ShoppingListItem } from "../src/domain/entities/shopping-list.js";
import { ShoppingListStatus } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    DomainValidationError,
    ShoppingListItemAlreadyPurchasedError,
    ShoppingListNotOpenError,
} from "../src/domain/errors.js";

const GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LIST = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ITEM = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NOW = new Date("2026-12-02T10:00:00.000Z");
const LATER = new Date("2026-12-03T10:00:00.000Z");

function newList(name = "Super"): ShoppingList {
    return ShoppingList.create({ id: LIST, groupId: GROUP, name, createdBy: USER, now: NOW });
}

function newItem(overrides: { name?: string; quantity?: number; estimatedPriceInCents?: number | null } = {}) {
    return ShoppingListItem.create({
        id: ITEM,
        listId: LIST,
        groupId: GROUP,
        name: overrides.name ?? "Leche",
        quantity: overrides.quantity,
        estimatedPriceInCents: overrides.estimatedPriceInCents,
        addedBy: USER,
        now: NOW,
    });
}

void test("R1: create deja la lista OPEN con createdBy y nombre recortado", () => {
    const list = newList("  Super  ");
    assert.equal(list.name, "Super");
    assert.equal(list.currentStatus, ShoppingListStatus.OPEN);
    assert.equal(list.createdBy, USER);
    assert.equal(list.createdAt.getTime(), NOW.getTime());
    assert.equal(list.updatedAt.getTime(), NOW.getTime());
});

void test("R3: nombre de lista vacio o de mas de 120 caracteres se rechaza", () => {
    assert.throws(() => newList("   "), DomainValidationError);
    assert.throws(() => newList("x".repeat(121)), DomainValidationError);
    assert.equal(newList("x".repeat(120)).name.length, 120);
});

void test("R5: el item nace PENDING con cantidad 1 por defecto y sin compra", () => {
    const item = newItem();
    assert.equal(item.quantity, 1);
    assert.equal(item.estimatedPriceInCents, null);
    assert.equal(item.isPurchased, false);
    assert.equal(item.purchasedByUserId, null);
    assert.equal(item.purchasedPriceInCents, null);
    assert.equal(item.purchasedAt, null);
    assert.equal(item.addedBy, USER);
    assert.equal(item.groupId, GROUP);
});

void test("R6: nombre del item vacio o largo, cantidad 0, decimal o 10000 y precio estimado invalido se rechazan", () => {
    assert.throws(() => newItem({ name: " " }), DomainValidationError);
    assert.throws(() => newItem({ name: "x".repeat(121) }), DomainValidationError);
    for (const quantity of [0, -1, 1.5, 10000, Number.NaN]) {
        assert.throws(() => newItem({ quantity }), DomainValidationError, String(quantity));
    }
    for (const price of [0, -5, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => newItem({ estimatedPriceInCents: price }), DomainValidationError, String(price));
    }
    assert.equal(newItem({ quantity: 9999 }).quantity, 9999);
    assert.equal(
        newItem({ estimatedPriceInCents: Number.MAX_SAFE_INTEGER }).estimatedPriceInCents,
        Number.MAX_SAFE_INTEGER,
    );
});

void test("R8: purchase guarda comprador, precio y fecha", () => {
    const item = newItem();
    item.purchase(USER.toUpperCase(), 2599, LATER);
    assert.equal(item.isPurchased, true);
    assert.equal(item.purchasedByUserId, USER);
    assert.equal(item.purchasedPriceInCents, 2599);
    assert.equal(item.purchasedAt?.getTime(), LATER.getTime());
    assert.equal(item.updatedAt.getTime(), LATER.getTime());
});

void test("R9: en el dominio, la segunda compra es 409 y no sobrescribe precio ni comprador", () => {
    const item = newItem();
    item.purchase(USER, 100, LATER);
    assert.throws(
        () => {
            item.purchase("ffffffff-ffff-4fff-8fff-ffffffffffff", 999);
        },
        (error: unknown) =>
            error instanceof ShoppingListItemAlreadyPurchasedError && error instanceof BusinessConflictError,
    );
    assert.equal(item.purchasedPriceInCents, 100);
    assert.equal(item.purchasedByUserId, USER);
});

void test("R8: precio 0, negativo o decimal en purchase es DomainValidationError", () => {
    for (const price of [0, -1, 1.5, Number.NaN]) {
        const item = newItem();
        assert.throws(() => {
            item.purchase(USER, price);
        }, DomainValidationError);
        assert.equal(item.isPurchased, false);
    }
});

void test("R6: assertOpen rechaza PURCHASED y CANCELLED con ShoppingListNotOpenError", () => {
    newList().assertOpen();
    const closed = newList();
    closed.close(LATER);
    assert.equal(closed.currentStatus, ShoppingListStatus.PURCHASED);
    assert.equal(closed.updatedAt.getTime(), LATER.getTime());
    assert.throws(() => {
        closed.assertOpen();
    }, ShoppingListNotOpenError);
    const cancelled = newList();
    cancelled.cancel();
    assert.throws(() => {
        cancelled.assertOpen();
    }, ShoppingListNotOpenError);
});

void test("R12: restore acepta datos coherentes y rechaza compra a medias, estado invalido y nombre vacio", () => {
    const purchased = newItem();
    purchased.purchase(USER, 500, LATER);
    const restored = ShoppingListItem.restore(purchased.toProps());
    assert.equal(restored.purchasedPriceInCents, 500);
    assert.equal(ShoppingListItem.restore(newItem().toProps()).isPurchased, false);

    const props = newItem().toProps();
    assert.throws(() => ShoppingListItem.restore({ ...props, purchasedBy: USER }), DomainValidationError);
    assert.throws(() => ShoppingListItem.restore({ ...props, purchasedPriceInCents: 5 }), DomainValidationError);
    assert.throws(() => ShoppingListItem.restore({ ...props, purchasedAt: LATER }), DomainValidationError);
    assert.throws(
        () => ShoppingListItem.restore({ ...props, purchasedBy: USER, purchasedPriceInCents: 0, purchasedAt: LATER }),
        DomainValidationError,
    );

    const listProps = {
        id: LIST,
        groupId: GROUP,
        name: "Super",
        createdBy: USER,
        status: ShoppingListStatus.OPEN,
        createdAt: NOW,
        updatedAt: NOW,
    };
    assert.equal(ShoppingList.restore(listProps).id, LIST);
    assert.throws(
        () => ShoppingList.restore({ ...listProps, status: "BOGUS" as unknown as ShoppingListStatus }),
        DomainValidationError,
    );
    assert.throws(() => ShoppingList.restore({ ...listProps, name: " " }), DomainValidationError);
});

void test("R13: los tipos de evento de listas pertenecen al agregado shopping_list", () => {
    assert.equal(aggregateOf(DomainEventType.SHOPPING_LIST_CREATED), "shopping_list");
    assert.equal(aggregateOf(DomainEventType.SHOPPING_LIST_ITEM_ADDED), "shopping_list");
    assert.equal(aggregateOf(DomainEventType.SHOPPING_LIST_ITEM_PURCHASED), "shopping_list");
});
