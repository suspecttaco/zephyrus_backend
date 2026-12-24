import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus, UserRole } from "../src/domain/enums.js";
import { rows } from "./support/entities-support.js";
import { withNotifications } from "./support/notifications-support.js";
import { settlementWorld } from "./support/settlement-http.js";

const PATHS = ["/api/v1/notificaciones", "/api/v1/notificaciones/unread-count"];

void test("R19: anonimas dan 401 (dentro de lo esperado) y con un usuario real dan 200 con la forma exacta", async () => {
    await withNotifications(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        await world.patch(world.carla, id, SettlementStatus.NOTIFIED);
        await app.settle();
        for (const route of PATHS) {
            const anonymous = await app.call("GET", route);
            assert.equal(anonymous.status, 401, route);
            const authed = await app.call("GET", route, world.beto);
            assert.equal(authed.status, 200, route);
        }
        const inbox = await app.call("GET", PATHS[0], world.beto);
        assert.deepEqual(Object.keys(inbox.body), ["data", "page", "limit", "total", "totalPages"]);
        assert.deepEqual(
            rows(inbox.body).map((item) => item.type),
            ["SETTLEMENT_NOTIFIED", "SETTLEMENT_CREATED"],
        );
        assert.deepEqual((await app.call("GET", PATHS[1], world.beto)).body, { unreadCount: 2 });
        assert.deepEqual((await app.call("GET", PATHS[1], world.carla)).body, { unreadCount: 1 });
    });
});

void test("R19: los roles global miembro, administrador y lector responden dentro de lo esperado, sin 5xx ni 405", async () => {
    await withNotifications(async (app) => {
        for (const role of [UserRole.MEMBER, UserRole.HOUSEHOLD_ADMIN, UserRole.READER]) {
            const who = await app.actor(role);
            for (const route of PATHS) {
                const reply = await app.call("GET", route, who);
                assert.equal(reply.status, 200, `${role} ${route}`);
            }
        }
    });
});
