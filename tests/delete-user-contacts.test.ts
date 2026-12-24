import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";

const USERS = "/api/v1/usuarios";

void test("N87 R22: los contactos, también los archivados, no impiden el borrado por el administrador y se eliminan", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const owner = await app.actor();
        assert.equal((await app.call("POST", "/api/v1/contactos", owner, { name: "Ana" })).status, 201);
        const created = await app.call("POST", "/api/v1/contactos", owner, { name: "Beto" });
        const contactId = String(created.body.id);
        assert.equal((await app.call("POST", `/api/v1/contactos/${contactId}/archivar`, owner, {})).status, 200);
        const total = async () => (await app.repos.contactRepository.countByOwner(owner.user.id)).total;
        assert.equal(await total(), 2);

        assert.equal((await app.call("DELETE", `${USERS}/${owner.user.id}`, admin)).status, 204);
        assert.equal(await total(), 0);
        assert.equal((await app.call("GET", `${USERS}/${owner.user.id}`, admin)).status, 404);
    });
});
