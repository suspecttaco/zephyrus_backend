import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupRole, ShoppingListStatus, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import {
    ADMIN_ID,
    GROUP_ID,
    MEMBER2_ID,
    MEMBER_ID,
    OUTSIDER_ID,
    READER_ID,
    ctx,
    shoppingListWorld,
} from "./support/shopping-list-world.js";

const PAGE = { page: 1, limit: 50 } as const;

void test("R7, R11: miembro, lector y administrador global leen detalle, listado e items; el ajeno recibe 403", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(MEMBER_ID));
    const item = await world.addItem(ctx(MEMBER_ID), list.id);
    await world.addItem(ctx(MEMBER_ID), list.id, { name: "Pan" });
    await world.purchase(ctx(MEMBER2_ID), list.id, item.id, 2500);
    for (const reader of [ctx(MEMBER_ID), ctx(READER_ID), ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN)]) {
        const found = await world.get.execute({ context: reader, listId: list.id });
        assert.deepEqual(found.summary, { itemCount: 2, purchasedCount: 1, spentInCents: 2500 });
        const page = await world.list.execute({ context: reader, groupId: GROUP_ID, query: PAGE });
        assert.equal(page.total, 1);
        assert.deepEqual(page.items[0].summary, { itemCount: 2, purchasedCount: 1, spentInCents: 2500 });
        assert.equal((await world.listItems.execute({ context: reader, listId: list.id, query: PAGE })).total, 2);
    }
    const outsider = ctx(OUTSIDER_ID);
    await assert.rejects(world.get.execute({ context: outsider, listId: list.id }), ForbiddenError);
    await assert.rejects(world.list.execute({ context: outsider, groupId: GROUP_ID, query: PAGE }), ForbiddenError);
    await assert.rejects(world.listItems.execute({ context: outsider, listId: list.id, query: PAGE }), ForbiddenError);
});

void test("R7: en listas, un id inexistente o mal formado es 403 y para el administrador global 404", async () => {
    const world = await shoppingListWorld();
    for (const listId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(world.get.execute({ context: ctx(MEMBER_ID), listId }), ForbiddenError);
        await assert.rejects(
            world.get.execute({ context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), listId }),
            NotFoundError,
        );
        await assert.rejects(world.listItems.execute({ context: ctx(MEMBER_ID), listId, query: PAGE }), ForbiddenError);
        await assert.rejects(
            world.listItems.execute({ context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), listId, query: PAGE }),
            NotFoundError,
        );
    }
});

void test("R11: el listado filtra por estado, ordena, pagina y aisla por hogar", async () => {
    const world = await shoppingListWorld();
    const first = await world.create(ctx(ADMIN_ID), { name: "b" });
    const second = await world.create(ctx(ADMIN_ID), { name: "a" });
    const closed = await world.repos.shoppingListRepository.findById(first.id);
    assert.ok(closed);
    closed.close();
    await world.repos.shoppingListRepository.save(closed);

    const otherGroupId = randomUUID();
    await world.repos.groupRepository.save(
        Group.create({ id: otherGroupId, name: "Otro", description: null, createdBy: ADMIN_ID }),
    );
    await world.repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: otherGroupId, userId: ADMIN_ID, role: GroupRole.GROUP_ADMIN }),
    );
    await world.create(ctx(ADMIN_ID), { groupId: otherGroupId, name: "ajena" });

    const admin = ctx(ADMIN_ID);
    const all = await world.list.execute({ context: admin, groupId: GROUP_ID, query: { ...PAGE, order: "desc" } });
    assert.deepEqual(
        all.items.map((entry) => entry.list.id),
        [second.id, first.id],
    );
    const byName = await world.list.execute({
        context: admin,
        groupId: GROUP_ID,
        query: { ...PAGE, sortBy: "name", order: "asc" },
    });
    assert.deepEqual(
        byName.items.map((entry) => entry.list.name),
        ["a", "b"],
    );
    const onlyClosed = await world.list.execute({
        context: admin,
        groupId: GROUP_ID,
        status: ShoppingListStatus.PURCHASED,
        query: PAGE,
    });
    assert.deepEqual(
        onlyClosed.items.map((entry) => entry.list.id),
        [first.id],
    );
    const paged = await world.list.execute({
        context: admin,
        groupId: GROUP_ID,
        query: { page: 2, limit: 1, sortBy: "createdAt", order: "asc" },
    });
    assert.equal(paged.total, 2);
    assert.deepEqual(
        paged.items.map((entry) => entry.list.id),
        [second.id],
    );
});

void test("R11: el filtro comprado, el orden y la paginacion de items aislan por lista", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(ADMIN_ID));
    const other = await world.create(ctx(ADMIN_ID), { name: "Otra" });
    const milk = await world.addItem(ctx(ADMIN_ID), list.id, { name: "Leche" });
    const bread = await world.addItem(ctx(ADMIN_ID), list.id, { name: "Pan" });
    await world.addItem(ctx(ADMIN_ID), other.id, { name: "Ajeno" });
    await world.purchase(ctx(ADMIN_ID), list.id, bread.id, 700);

    const admin = ctx(ADMIN_ID);
    const pending = await world.listItems.execute({ context: admin, listId: list.id, purchased: false, query: PAGE });
    assert.deepEqual(
        pending.items.map((entry) => entry.id),
        [milk.id],
    );
    const bought = await world.listItems.execute({ context: admin, listId: list.id, purchased: true, query: PAGE });
    assert.deepEqual(
        bought.items.map((entry) => entry.id),
        [bread.id],
    );
    const desc = await world.listItems.execute({
        context: admin,
        listId: list.id,
        query: { ...PAGE, sortBy: "createdAt", order: "desc" },
    });
    assert.deepEqual(
        desc.items.map((entry) => entry.id),
        [bread.id, milk.id],
    );
    const page2 = await world.listItems.execute({
        context: admin,
        listId: list.id,
        query: { page: 2, limit: 1, sortBy: "createdAt", order: "asc" },
    });
    assert.equal(page2.total, 2);
    assert.deepEqual(
        page2.items.map((entry) => entry.id),
        [bread.id],
    );
});

void test("R11: una lista sin items devuelve agregados en cero", async () => {
    const world = await shoppingListWorld();
    const list = await world.create(ctx(ADMIN_ID));
    assert.deepEqual((await world.get.execute({ context: ctx(ADMIN_ID), listId: list.id })).summary, {
        itemCount: 0,
        purchasedCount: 0,
        spentInCents: 0,
    });
});
