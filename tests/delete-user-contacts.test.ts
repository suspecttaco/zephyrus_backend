import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { errorCode, withEntities } from "./support/entities-support.js";

const USERS = "/api/v1/usuarios";

void test("R13: borrar un usuario con contactos propios responde 409 y el usuario y sus contactos siguen", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const owner = await app.actor();
        assert.equal((await app.call("POST", "/api/v1/contactos", owner, { name: "Ana" })).status, 201);

        const reply = await app.call("DELETE", `${USERS}/${owner.user.id}`, admin);
        assert.equal(reply.status, 409);
        assert.equal(errorCode(reply), "conflict");
        assert.equal((await app.call("GET", `${USERS}/${owner.user.id}`, admin)).status, 200);
        assert.equal((await app.call("GET", "/api/v1/contactos", owner)).body.total, 1);
    });
});

void test("R13: un contacto archivado tambien impide borrar al usuario, y con 0 contactos el borrado procede", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const owner = await app.actor();
        const free = await app.actor();
        const created = await app.call("POST", "/api/v1/contactos", owner, { name: "Ana" });
        const contactId = String(created.body.id);
        assert.equal((await app.call("POST", `/api/v1/contactos/${contactId}/archivar`, owner, {})).status, 200);
        assert.equal((await app.call("DELETE", `${USERS}/${owner.user.id}`, admin)).status, 409);

        assert.equal((await app.call("DELETE", `/api/v1/contactos/${contactId}`, owner)).status, 204);
        assert.equal((await app.call("DELETE", `${USERS}/${owner.user.id}`, admin)).status, 204);
        assert.equal((await app.call("DELETE", `${USERS}/${free.user.id}`, admin)).status, 204);
    });
});
