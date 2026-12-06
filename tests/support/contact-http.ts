import assert from "node:assert/strict";
import { UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const CONTACTS = "/api/v1/contactos";

export async function contactHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lectorGlobal = await app.actor(UserRole.READER);
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);

    const create = (who: Actor | undefined, body: unknown): Promise<Reply> => app.call("POST", CONTACTS, who, body);
    const contact = async (who: Actor, body: Body = { name: "Contacto" }): Promise<Body> => {
        const reply = await create(who, body);
        assert.equal(reply.status, 201);
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${CONTACTS}/${id}`, who);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${CONTACTS}${query === "" ? "" : `?${query}`}`, who);
    const patch = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("PATCH", `${CONTACTS}/${id}`, who, body);
    const archive = (who: Actor | undefined, id: string, body: unknown = {}) =>
        app.call("POST", `${CONTACTS}/${id}/archivar`, who, body);
    const restore = (who: Actor | undefined, id: string, body: unknown = {}) =>
        app.call("POST", `${CONTACTS}/${id}/restaurar`, who, body);
    const remove = (who: Actor | undefined, id: string) => app.call("DELETE", `${CONTACTS}/${id}`, who);

    return { app, ana, beto, lectorGlobal, admin, create, contact, get, list, patch, archive, restore, remove };
}

export type ContactWorld = Awaited<ReturnType<typeof contactHttpWorld>>;

export async function withContactWorld(
    run: (world: ContactWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await contactHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
