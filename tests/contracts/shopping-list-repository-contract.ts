import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "../../src/domain/entities/group.js";
import { ShoppingList, ShoppingListItem } from "../../src/domain/entities/shopping-list.js";
import { ShoppingListStatus } from "../../src/domain/enums.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

function newList(overrides: Partial<{ groupId: string; name: string; minute: number }> = {}): ShoppingList {
    return ShoppingList.create({
        id: randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        name: overrides.name ?? "Super",
        createdBy: DEMO_USER_ID,
        now: at(overrides.minute ?? 0),
    });
}

function newItem(
    list: ShoppingList,
    overrides: Partial<{ name: string; quantity: number; estimatedPriceInCents: number | null; minute: number }> = {},
): ShoppingListItem {
    return ShoppingListItem.create({
        id: randomUUID(),
        listId: list.id,
        groupId: list.groupId,
        name: overrides.name ?? "Leche",
        quantity: overrides.quantity,
        estimatedPriceInCents: overrides.estimatedPriceInCents,
        addedBy: DEMO_USER_ID,
        now: at(overrides.minute ?? 0),
    });
}

export function defineShoppingListRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`shopping list repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function otherGroup(repos: ContractRepositories): Promise<string> {
            const id = randomUUID();
            await repos.groupRepository.save(
                Group.restore({
                    id,
                    name: "Otro hogar",
                    description: null,
                    createdBy: DEMO_USER_ID,
                    createdAt: at(0),
                    updatedAt: at(0),
                    deletedAt: null,
                }),
            );
            return id;
        }

        async function listWithItems(
            repos: ContractRepositories,
            names: readonly string[],
            overrides: { groupId?: string } = {},
        ): Promise<{ list: ShoppingList; items: ShoppingListItem[] }> {
            const list = newList({ groupId: overrides.groupId });
            await repos.shoppingListRepository.save(list);
            const items: ShoppingListItem[] = [];
            for (const [index, name] of names.entries()) {
                const item = newItem(list, { name, minute: index });
                await repos.shoppingListRepository.saveItem(item);
                items.push(item);
            }
            return { list, items };
        }

        void test("R12: save y findById conservan todos los campos de la lista", () =>
            withRepos(async (repos) => {
                const list = newList({ name: `ñ 日本 '); DROP TABLE listas_compras;--` });
                await repos.shoppingListRepository.save(list);
                const found = await repos.shoppingListRepository.findById(list.id);
                assert.ok(found);
                assert.equal(found.id, list.id);
                assert.equal(found.groupId, DEMO_GROUP_ID);
                assert.equal(found.name, list.name);
                assert.equal(found.createdBy, DEMO_USER_ID);
                assert.equal(found.currentStatus, ShoppingListStatus.OPEN);
                assert.equal(found.createdAt.getTime(), at(0).getTime());
                assert.equal(found.updatedAt.getTime(), at(0).getTime());
            }));

        void test("R12: id inexistente o mal formado devuelve null en lista e item", () =>
            withRepos(async (repos) => {
                assert.equal(await repos.shoppingListRepository.findById(randomUUID()), null);
                assert.equal(await repos.shoppingListRepository.findById(NOT_A_UUID), null);
                assert.equal(await repos.shoppingListRepository.findItem(randomUUID()), null);
                assert.equal(await repos.shoppingListRepository.findItem(NOT_A_UUID), null);
            }));

        void test("R12: save repetido actualiza solo el estado y la fecha de actualizacion", () =>
            withRepos(async (repos) => {
                const list = newList();
                await repos.shoppingListRepository.save(list);
                list.close(at(30));
                await repos.shoppingListRepository.save(list);
                const found = await repos.shoppingListRepository.findById(list.id);
                assert.ok(found);
                assert.equal(found.currentStatus, ShoppingListStatus.PURCHASED);
                assert.equal(found.updatedAt.getTime(), at(30).getTime());
                assert.equal(found.createdAt.getTime(), at(0).getTime());
                assert.equal((await repos.shoppingListRepository.findByGroup(DEMO_GROUP_ID)).length, 1);
            }));

        void test("R11: findByGroup y search aislan por hogar y filtran por estado", () =>
            withRepos(async (repos) => {
                const group = await otherGroup(repos);
                const open = newList({ minute: 1 });
                const closed = newList({ minute: 2 });
                closed.close(at(3));
                const foreign = newList({ groupId: group, minute: 3 });
                for (const list of [open, closed, foreign]) await repos.shoppingListRepository.save(list);

                const byGroup = await repos.shoppingListRepository.findByGroup(DEMO_GROUP_ID);
                assert.deepEqual(byGroup.map((list) => list.id).sort(), [open.id, closed.id].sort());
                const all = await repos.shoppingListRepository.search({ ...PAGE, groupId: DEMO_GROUP_ID });
                assert.equal(all.total, 2);
                const onlyClosed = await repos.shoppingListRepository.search({
                    ...PAGE,
                    groupId: DEMO_GROUP_ID,
                    status: ShoppingListStatus.PURCHASED,
                });
                assert.deepEqual(
                    onlyClosed.items.map((list) => list.id),
                    [closed.id],
                );
                const foreignPage = await repos.shoppingListRepository.search({ ...PAGE, groupId: group });
                assert.deepEqual(
                    foreignPage.items.map((list) => list.id),
                    [foreign.id],
                );
            }));

        void test("R11: search ordena por fecha, nombre e id, desempata de forma estable y pagina", () =>
            withRepos(async (repos) => {
                const lists = [
                    newList({ name: "b", minute: 0 }),
                    newList({ name: "a", minute: 1 }),
                    newList({ name: "b", minute: 1 }),
                    newList({ name: "c", minute: 2 }),
                ];
                for (const list of lists) await repos.shoppingListRepository.save(list);
                const ids = async (
                    query: Partial<Parameters<typeof repos.shoppingListRepository.search>[0]>,
                ): Promise<string[]> =>
                    (
                        await repos.shoppingListRepository.search({ ...PAGE, groupId: DEMO_GROUP_ID, ...query })
                    ).items.map((list) => list.id);
                assert.deepEqual(await ids({}), [lists[3].id, lists[2].id, lists[1].id, lists[0].id]);
                assert.deepEqual(
                    await ids({ sortBy: "createdAt", order: "asc" }),
                    lists.map((list) => list.id),
                );
                assert.deepEqual(await ids({ sortBy: "name", order: "asc" }), [
                    lists[1].id,
                    lists[0].id,
                    lists[2].id,
                    lists[3].id,
                ]);
                assert.deepEqual(await ids({ sortBy: "id", order: "asc" }), lists.map((list) => list.id).sort());
                const second = await repos.shoppingListRepository.search({
                    page: 2,
                    limit: 3,
                    groupId: DEMO_GROUP_ID,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((list) => list.id),
                    [lists[3].id],
                );
            }));

        void test("R12: saveItem y findItem conservan todos los campos y la compra", () =>
            withRepos(async (repos) => {
                const list = newList();
                await repos.shoppingListRepository.save(list);
                const item = newItem(list, { name: "Pan ñ", quantity: 3, estimatedPriceInCents: 1250, minute: 4 });
                await repos.shoppingListRepository.saveItem(item);
                const pending = await repos.shoppingListRepository.findItem(item.id);
                assert.ok(pending);
                assert.equal(pending.listId, list.id);
                assert.equal(pending.groupId, DEMO_GROUP_ID);
                assert.equal(pending.name, "Pan ñ");
                assert.equal(pending.quantity, 3);
                assert.equal(pending.estimatedPriceInCents, 1250);
                assert.equal(pending.addedBy, DEMO_USER_ID);
                assert.equal(pending.isPurchased, false);
                assert.equal(pending.createdAt.getTime(), at(4).getTime());

                pending.purchase(OTHER_USER_ID, 9_007_199_254_740_000, at(40));
                await repos.shoppingListRepository.saveItem(pending);
                const purchased = await repos.shoppingListRepository.findItem(item.id);
                assert.ok(purchased);
                assert.equal(purchased.isPurchased, true);
                assert.equal(purchased.purchasedByUserId, OTHER_USER_ID);
                assert.equal(purchased.purchasedPriceInCents, 9_007_199_254_740_000);
                assert.equal(purchased.purchasedAt?.getTime(), at(40).getTime());
                assert.equal(purchased.updatedAt.getTime(), at(40).getTime());
                assert.equal(purchased.name, "Pan ñ");
                assert.equal(purchased.estimatedPriceInCents, 1250);
            }));

        void test("R11: searchItems aisla por lista, filtra por compra y ordena", () =>
            withRepos(async (repos) => {
                const first = await listWithItems(repos, ["b", "a", "c"]);
                const second = await listWithItems(repos, ["z"]);
                const bought = await repos.shoppingListRepository.findItem(first.items[2].id);
                assert.ok(bought);
                bought.purchase(DEMO_USER_ID, 500, at(50));
                await repos.shoppingListRepository.saveItem(bought);
                const earlier = await repos.shoppingListRepository.findItem(first.items[0].id);
                assert.ok(earlier);
                earlier.purchase(DEMO_USER_ID, 700, at(45));
                await repos.shoppingListRepository.saveItem(earlier);

                const ids = async (
                    query: Partial<Parameters<typeof repos.shoppingListRepository.searchItems>[0]>,
                ): Promise<string[]> =>
                    (
                        await repos.shoppingListRepository.searchItems({ ...PAGE, listId: first.list.id, ...query })
                    ).items.map((item) => item.id);
                const [b, a, c] = first.items.map((item) => item.id);
                assert.deepEqual(await ids({}), [b, a, c]);
                assert.deepEqual(await ids({ order: "desc" }), [c, a, b]);
                assert.deepEqual(await ids({ sortBy: "name", order: "asc" }), [a, b, c]);
                assert.deepEqual(await ids({ purchased: true, sortBy: "purchasedAt", order: "asc" }), [b, c]);
                assert.deepEqual(await ids({ purchased: true, sortBy: "purchasedAt", order: "desc" }), [c, b]);
                assert.deepEqual(await ids({ purchased: false }), [a]);
                assert.deepEqual(await ids({ sortBy: "purchasedAt", order: "asc" }), [b, c, a]);
                const paged = await repos.shoppingListRepository.searchItems({
                    page: 2,
                    limit: 2,
                    listId: first.list.id,
                });
                assert.equal(paged.total, 3);
                assert.deepEqual(
                    paged.items.map((item) => item.id),
                    [c],
                );
                const other = await repos.shoppingListRepository.searchItems({ ...PAGE, listId: second.list.id });
                assert.deepEqual(
                    other.items.map((item) => item.id),
                    [second.items[0].id],
                );
                const none = await repos.shoppingListRepository.searchItems({ ...PAGE, listId: NOT_A_UUID });
                assert.deepEqual(none, { items: [], total: 0 });
            }));

        void test("R11: summarize cuenta items, compras y gasto exactos, con listas vacias y aisladas", () =>
            withRepos(async (repos) => {
                const group = await otherGroup(repos);
                const full = await listWithItems(repos, ["a", "b", "c"]);
                const empty = await listWithItems(repos, []);
                const foreign = await listWithItems(repos, ["x"], { groupId: group });
                for (const [index, price] of [1000, 2500].entries()) {
                    const item = await repos.shoppingListRepository.findItem(full.items[index].id);
                    assert.ok(item);
                    item.purchase(DEMO_USER_ID, price, at(60));
                    await repos.shoppingListRepository.saveItem(item);
                }
                const summaries = await repos.shoppingListRepository.summarize([
                    full.list.id,
                    empty.list.id,
                    foreign.list.id,
                ]);
                assert.deepEqual(summaries.get(full.list.id), { itemCount: 3, purchasedCount: 2, spentInCents: 3500 });
                assert.deepEqual(summaries.get(empty.list.id), { itemCount: 0, purchasedCount: 0, spentInCents: 0 });
                assert.deepEqual(summaries.get(foreign.list.id), { itemCount: 1, purchasedCount: 0, spentInCents: 0 });
                const partial = await repos.shoppingListRepository.summarize([full.list.id]);
                assert.equal(partial.size, 1);
                assert.equal((await repos.shoppingListRepository.summarize([])).size, 0);
            }));

        void test("R12: removeItem borra solo el item pedido", () =>
            withRepos(async (repos) => {
                const { list, items } = await listWithItems(repos, ["a", "b"]);
                await repos.shoppingListRepository.removeItem(items[0].id);
                assert.equal(await repos.shoppingListRepository.findItem(items[0].id), null);
                assert.ok(await repos.shoppingListRepository.findItem(items[1].id));
                const summary = await repos.shoppingListRepository.summarize([list.id]);
                assert.equal(summary.get(list.id)?.itemCount, 1);
                await repos.shoppingListRepository.removeItem(randomUUID());
            }));
    });
}
