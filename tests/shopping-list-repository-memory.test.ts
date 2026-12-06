import { test } from "node:test";
import assert from "node:assert/strict";
import { ShoppingList, ShoppingListItem } from "../src/domain/entities/shopping-list.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineShoppingListRepositoryContract } from "./contracts/shopping-list-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineShoppingListRepositoryContract("memory", memoryBackend);

void test("R10: el rollback de la unidad de trabajo descarta listas, items y compras guardados dentro", async () => {
    const { repos } = await memoryBackend();
    const list = ShoppingList.create({
        id: crypto.randomUUID(),
        groupId: DEMO_GROUP_ID,
        name: "Super",
        createdBy: DEMO_USER_ID,
    });
    const item = ShoppingListItem.create({
        id: crypto.randomUUID(),
        listId: list.id,
        groupId: DEMO_GROUP_ID,
        name: "Leche",
        addedBy: DEMO_USER_ID,
    });
    await repos.shoppingListRepository.save(list);
    await repos.shoppingListRepository.saveItem(item);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                const bought = await repos.shoppingListRepository.findItem(item.id);
                bought?.purchase(DEMO_USER_ID, 100);
                if (bought) await repos.shoppingListRepository.saveItem(bought);
                await repos.shoppingListRepository.saveItem(
                    ShoppingListItem.create({
                        id: crypto.randomUUID(),
                        listId: list.id,
                        groupId: DEMO_GROUP_ID,
                        name: "Pan",
                        addedBy: DEMO_USER_ID,
                    }),
                );
                await repos.shoppingListRepository.save(
                    ShoppingList.create({
                        id: crypto.randomUUID(),
                        groupId: DEMO_GROUP_ID,
                        name: "Otra",
                        createdBy: DEMO_USER_ID,
                    }),
                );
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal((await repos.shoppingListRepository.findItem(item.id))?.isPurchased, false);
    assert.equal((await repos.shoppingListRepository.summarize([list.id])).get(list.id)?.itemCount, 1);
    assert.equal((await repos.shoppingListRepository.findByGroup(DEMO_GROUP_ID)).length, 1);
});
