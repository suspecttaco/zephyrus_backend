import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";

const AUDIT = "/api/v1/audit-logs";

void test("R20: el anonimo da 401, un administrador 200 y un miembro y un lector 403", async () => {
    await withEntities(async (app) => {
        assert.equal((await app.call("GET", AUDIT)).status, 401);
        const admin = await app.call("GET", AUDIT, await app.actor(UserRole.HOUSEHOLD_ADMIN));
        assert.equal(admin.status, 200);
        const member = await app.call("GET", AUDIT, await app.actor(UserRole.MEMBER));
        assert.equal(member.status, 403);
        const reader = await app.call("GET", AUDIT, await app.actor(UserRole.READER));
        assert.equal(reader.status, 403);
    });
});

void test("R22: el administrador sigue viendo 200 aunque haya entradas de seguridad y el miembro 403 deja su fila", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        assert.equal((await app.call("GET", AUDIT, member)).status, 403);
        const admin = await app.call("GET", AUDIT, await app.actor(UserRole.HOUSEHOLD_ADMIN));
        assert.equal(admin.status, 200);
        assert.equal(admin.body.total, 1);
    });
});
