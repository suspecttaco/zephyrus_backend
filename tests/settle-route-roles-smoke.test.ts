import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";

const SETTLE = "/api/v1/liquidaciones/saldar";

void test("saldar con el cuerpo {}: 401 sin token, 403 al lector y 400 a miembro y administrador", async () => {
    await withEntities(async (app) => {
        assert.equal((await app.call("POST", SETTLE, undefined, {})).status, 401);
        const reader = await app.actor(UserRole.READER);
        assert.equal((await app.call("POST", SETTLE, reader, {})).status, 403);
        for (const role of [UserRole.MEMBER, UserRole.HOUSEHOLD_ADMIN]) {
            const actor = await app.actor(role);
            const reply = await app.call("POST", SETTLE, actor, {});
            assert.equal(reply.status, 400, role);
        }
    });
});
