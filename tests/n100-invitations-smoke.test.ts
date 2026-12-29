import { test } from "node:test";
import assert from "node:assert/strict";
import { withEntities, rows } from "./support/entities-support.js";

void test("N100: invitar, consultar, aceptar, salir y revocar de punta a punta", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const home = await app.call("POST", "/api/v1/grupohogares", ana, { name: "Casa" });
        assert.equal(home.status, 201);
        const groupId = String(home.body.id);
        const invitations = `/api/v1/grupohogares/${groupId}/invitaciones`;

        const invitation = await app.call("POST", invitations, ana, {});
        assert.equal(invitation.status, 201);
        const body = { code: invitation.body.code };
        assert.equal((await app.call("POST", "/api/v1/invitaciones/consultar", beto, body)).status, 200);
        assert.equal((await app.call("POST", "/api/v1/invitaciones/aceptar", beto, body)).body.memberCount, 2);
        assert.deepEqual(rows((await app.call("GET", invitations, ana)).body), []);

        const spare = await app.call("POST", invitations, ana, { role: "READER" });
        const removed = await app.call("DELETE", `${invitations}/${String(spare.body.id)}`, ana);
        assert.equal(removed.status, 204);
        const revoked = await app.call("POST", "/api/v1/invitaciones/aceptar", beto, { code: spare.body.code });
        assert.equal(revoked.status, 404);

        const leave = `/api/v1/grupohogares/${groupId}/miembros/${beto.user.id}`;
        assert.equal((await app.call("DELETE", leave, beto)).status, 204);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${groupId}`, beto)).status, 403);
    });
});
