import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";
import { settlementWorld } from "./support/settlement-http.js";

const EVENTS = "/api/v1/eventos";
const AUDIT = "/api/v1/audit-logs";

void test("R26: anonima da 401 y con un usuario real cada rol recibe 200", async () => {
    await withEntities(async (app) => {
        const anonymous = await app.call("GET", EVENTS);
        assert.equal(anonymous.status, 401);
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.ok(id);
        for (const role of [UserRole.MEMBER, UserRole.HOUSEHOLD_ADMIN, UserRole.READER]) {
            const reply = await app.call("GET", EVENTS, await app.actor(role));
            assert.equal(reply.status, 200, role);
        }
        const feed = await app.call("GET", EVENTS, world.ana);
        assert.deepEqual(Object.keys(feed.body), ["data", "page", "limit", "total", "totalPages"]);
        assert.deepEqual(
            rows(feed.body).map((item) => item.type),
            ["settlement.created", "expense.created"],
        );
    });
});

void test("R26: /audit-logs da 401 al anonimo", async () => {
    await withEntities(async (app) => {
        const reply = await app.call("GET", AUDIT);
        assert.equal(reply.status, 401);
    });
});
