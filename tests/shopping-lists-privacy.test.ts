import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementType } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { shoppingListHttpWorld, withShoppingListWorld } from "./support/shopping-list-http.js";

void test("R7: un usuario de otro hogar no ve listas, items, agregados, eventos ni bitacora de otro hogar", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList({ name: "Secreta" })).id);
        const item = await world.item(id, { name: "Privado" });
        await world.purchase(world.beto, id, String(item.id), { priceInCents: 4321 });
        const strangerGroup = await app.seedGroup(world.ajeno.user);
        const strangerList = String(
            (await world.shoppingList({ groupId: strangerGroup.id, name: "Ajena" }, world.ajeno)).id,
        );

        for (const reply of [
            await world.get(world.ajeno, id),
            await world.items(world.ajeno, id),
            await world.list(world.ajeno),
        ]) {
            assert.equal(reply.status, 403);
            assert.ok(!JSON.stringify(reply.body).includes("Secreta"));
        }
        const ownList = await app.call("GET", `/api/v1/listas-compras?grupo=${strangerGroup.id}`, world.ajeno);
        assert.deepEqual(
            rows(ownList.body).map((row) => row.id),
            [strangerList],
        );
        assert.equal(rows((await world.items(world.ajeno, strangerList)).body).length, 0);

        const events = await app.call(
            "GET",
            `/api/v1/eventos?agregado=shopping_list&grupo=${world.group.id}`,
            world.ajeno,
        );
        assert.equal(events.status, 403);
        const visible = await app.call("GET", "/api/v1/eventos?agregado=shopping_list", world.ajeno);
        assert.ok(!JSON.stringify(visible.body).includes(id));
        const audit = await app.call("GET", "/api/v1/bitacora?accion=shopping_list.item_purchased", world.ajeno);
        assert.ok(!JSON.stringify(audit.body).includes(id));
    });
});

void test("R7: un miembro ve lo agregado y comprado por otro, con el comprador y el precio", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList({}, world.beto)).id);
        const item = await world.item(id, { name: "Leche", quantity: 2 }, world.beto);
        await world.purchase(world.beto, id, String(item.id), { priceInCents: 999 });
        assert.equal((await world.get(world.admin, id)).status, 403);
        for (const who of [world.carla, world.lector, world.ana]) {
            const detail = await world.get(who, id);
            assert.deepEqual(
                [detail.body.itemCount, detail.body.purchasedCount, detail.body.spentInCents],
                [1, 1, 999],
            );
            const [seen] = rows((await world.items(who, id)).body);
            assert.equal(seen.purchasedBy, world.beto.user.id);
            assert.equal(seen.purchasedPriceInCents, 999);
            assert.equal(seen.quantity, 2);
        }
    });
});

void test("R8, R7: la compra no cambia cuentas, movimientos, balance, balances ni deudas del hogar", async () => {
    await withShoppingListWorld(async (world, app) => {
        const account = Account.create({
            id: crypto.randomUUID(),
            userId: world.beto.user.id,
            name: "Cuenta",
            type: AccountType.DEBIT,
        });
        account.applyMovement(MovementType.INCOME, Money.fromCents(10000));
        await app.repos.accountRepository.save(account);
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const snapshot = async (): Promise<Body[]> => {
            const paths = [
                `/api/v1/cuentas/${account.id}`,
                `/api/v1/cuentas/${account.id}/movimientos`,
                `/api/v1/grupos/${world.group.id}/balance`,
                `/api/v1/grupos/${world.group.id}/balances`,
                `/api/v1/grupos/${world.group.id}/deudas`,
            ];
            const out: Body[] = [];
            for (const path of paths) {
                const reply = await app.call("GET", path, path.includes("/cuentas/") ? world.beto : world.ana);
                assert.equal(reply.status, 200, path);
                out.push(reply.body);
            }
            return out;
        };
        const before = await snapshot();
        assert.equal((await world.purchase(world.beto, id, item, { priceInCents: 7777 })).status, 200);
        assert.deepEqual(await snapshot(), before);
        assert.deepEqual(rows((await app.call("GET", `/api/v1/grupos/${world.group.id}/deudas`, world.ana)).body), []);
    });
});

void test("R14: con la capa de cache real una lectura posterior a la compra no es obsoleta y las listas no se cachean", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const world = await shoppingListHttpWorld(app);
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        assert.equal((await world.get(world.beto, id)).body.purchasedCount, 0);
        assert.equal((await world.get(world.beto, id)).body.purchasedCount, 0);
        assert.equal((await world.items(world.beto, id)).body.total, 1);
        assert.equal((await world.purchase(world.beto, id, item, { priceInCents: 500 })).status, 200);
        const detail = await world.get(world.beto, id);
        assert.deepEqual([detail.body.purchasedCount, detail.body.spentInCents], [1, 500]);
        const [seen] = rows((await world.items(world.beto, id, "comprado=true")).body);
        assert.equal(seen.purchasedPriceInCents, 500);
        const second = await world.item(id, { name: "Pan" });
        assert.equal((await world.get(world.beto, id)).body.itemCount, 2);
        assert.equal((await world.items(world.beto, id)).body.total, 2);
        assert.ok(second.id);
        assert.equal((await world.list(world.beto)).headers.get("cache-control"), "no-store");
        assert.equal((await world.get(world.beto, id)).headers.get("cache-control"), "no-store");
    });
});
