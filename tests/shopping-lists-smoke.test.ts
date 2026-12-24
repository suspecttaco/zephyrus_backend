import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOPPING_LISTS, withShoppingListWorld } from "./support/shopping-list-http.js";

void test("R18: el flujo completo de listas de compras sobre el servidor real en memoria", async () => {
    await withShoppingListWorld(async (world, app) => {
        const created = await world.create(world.beto, { name: "Súper de la semana" });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = String(created.body.id);
        assert.equal(created.body.status, "OPEN");
        assert.equal(created.body.itemCount, 0);

        assert.equal((await world.create(world.lector)).status, 403);
        assert.equal((await world.create(world.ajeno)).status, 403);
        assert.equal((await app.call("POST", SHOPPING_LISTS, world.beto, {})).status, 400);

        const milk = await world.addItem(world.carla, id, { name: "Leche", quantity: 2, estimatedPriceInCents: 900 });
        assert.equal(milk.status, 201, JSON.stringify(milk.body));
        assert.equal(milk.body.quantity, 2);
        assert.equal(milk.body.status, "PENDING");
        const bread = await world.addItem(world.beto, id, { name: "Pan" });
        assert.equal(bread.body.quantity, 1);
        assert.equal((await world.addItem(world.lector, id, { name: "Sal" })).status, 403);
        assert.equal((await world.addItem(world.beto, id, {})).status, 400);

        const bought = await world.purchase(world.carla, id, String(milk.body.id), { priceInCents: 1800 });
        assert.equal(bought.status, 200, JSON.stringify(bought.body));
        assert.equal(bought.body.status, "PURCHASED");
        assert.equal(bought.body.purchasedPriceInCents, 1800);
        assert.equal(bought.body.purchasedBy, world.carla.user.id);
        const again = await world.purchase(world.beto, id, String(milk.body.id), { priceInCents: 1 });
        assert.equal(again.status, 409);

        const otherList = String((await world.shoppingList({ name: "Otra" })).id);
        const foreignItem = await world.item(otherList, { name: "Ajeno" });
        assert.equal((await world.purchase(world.beto, id, String(foreignItem.id), { priceInCents: 5 })).status, 404);

        const detail = await world.get(world.lector, id);
        assert.equal(detail.status, 200);
        assert.deepEqual([detail.body.itemCount, detail.body.purchasedCount, detail.body.spentInCents], [2, 1, 1800]);
        assert.equal((await world.get(world.ajeno, id)).status, 403);
        assert.equal((await world.items(world.lector, id)).body.total, 2);
        assert.equal((await world.list(world.lector)).body.total, 2);
    });
});
