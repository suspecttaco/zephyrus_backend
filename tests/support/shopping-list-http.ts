import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const SHOPPING_LISTS = "/api/v1/listas-compras";

// Hogar de pruebas: ana administra, beto y carla son miembros, lector solo lee y ajeno no pertenece.
export async function shoppingListHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const lector = await app.actor();
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const lectorGlobal = await app.actor(UserRole.READER);
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);

    const listBody = (overrides: Body = {}): Body => ({ groupId: group.id, name: "Super", ...overrides });
    const create = (who: Actor | undefined, overrides: Body = {}): Promise<Reply> =>
        app.call("POST", SHOPPING_LISTS, who, listBody(overrides));
    const shoppingList = async (overrides: Body = {}, who: Actor = ana): Promise<Body> => {
        const reply = await create(who, overrides);
        assert.equal(reply.status, 201);
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${SHOPPING_LISTS}/${id}`, who);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${SHOPPING_LISTS}?grupo=${group.id}${query === "" ? "" : `&${query}`}`, who);
    const addItem = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${SHOPPING_LISTS}/${id}/items`, who, body);
    const item = async (id: string, body: Body = { name: "Leche" }, who: Actor = ana): Promise<Body> => {
        const reply = await addItem(who, id, body);
        assert.equal(reply.status, 201);
        return reply.body;
    };
    const items = (who: Actor | undefined, id: string, query = "") =>
        app.call("GET", `${SHOPPING_LISTS}/${id}/items${query === "" ? "" : `?${query}`}`, who);
    const purchase = (who: Actor | undefined, id: string, itemId: string, body: unknown) =>
        app.call("POST", `${SHOPPING_LISTS}/${id}/items/${itemId}/comprar`, who, body);

    return {
        app,
        ana,
        beto,
        carla,
        lector,
        ajeno,
        admin,
        lectorGlobal,
        group,
        listBody,
        create,
        shoppingList,
        get,
        list,
        addItem,
        item,
        items,
        purchase,
    };
}

export type ShoppingListHttpWorld = Awaited<ReturnType<typeof shoppingListHttpWorld>>;

export async function withShoppingListWorld(
    run: (world: ShoppingListHttpWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await shoppingListHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
