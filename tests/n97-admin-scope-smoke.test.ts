import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { rows, startEntitiesApp } from "./support/entities-support.js";

void test("smoke N97: el administrador gestiona cuentas y bitácora y no entra en hogares ajenos", async () => {
    const app = await startEntitiesApp();
    try {
        const owner = await app.actor();
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const foreign = await app.seedGroup(owner.user);
        const mine = await app.seedGroup(owner.user, [[admin.user, GroupRole.MEMBER]]);

        assert.equal((await app.call("GET", "/api/v1/usuarios", admin)).status, 200);
        assert.equal((await app.call("GET", "/api/v1/bitacora", admin)).status, 200);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${foreign.id}`, admin)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${mine.id}`, admin)).status, 200);
        const list = await app.call("GET", "/api/v1/grupohogares", admin);
        assert.deepEqual(
            rows(list.body).map((row) => row.id),
            [mine.id],
        );
        const me = await app.call("GET", "/api/v1/auth/me", admin);
        assert.equal(me.body.role, "SYSTEM_ADMIN");
        const old = await app.call("PATCH", `/api/v1/usuarios/${owner.user.id}/rol`, admin, {
            role: "HOUSEHOLD_ADMIN",
        });
        assert.equal(old.status, 400);
    } finally {
        await app.close();
    }
});
