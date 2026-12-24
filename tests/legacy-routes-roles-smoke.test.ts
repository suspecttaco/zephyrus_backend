import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { E12_LINES } from "./support/legacy-role-routes.js";

void test("las 30 rutas heredadas devuelven un código esperado y ningún 5xx sin token", async () => {
    const lines = E12_LINES;
    assert.equal(lines.length, 30);
    await withEntities(async (app) => {
        for (const line of lines) {
            const reply = await app.call(line.method, line.path, undefined, line.body);
            assert.ok(reply.status < 500, `${line.method} ${line.path} -> ${String(reply.status)}`);
            assert.ok(line.allowed.includes(reply.status), `${line.method} ${line.path} -> ${String(reply.status)}`);
            assert.equal(reply.status, 401);
        }
    });
});

for (const role of [UserRole.HOUSEHOLD_ADMIN, UserRole.MEMBER, UserRole.READER]) {
    void test(`las 30 rutas heredadas devuelven un código esperado y ningún 5xx con rol ${role}`, async () => {
        const lines = E12_LINES;
        await withEntities(async (app) => {
            const actor: Actor = await app.actor(role);
            const seen = new Set<number>();
            for (const line of lines) {
                const reply = await app.call(line.method, line.path, actor, line.body);
                seen.add(reply.status);
                assert.ok(reply.status < 500, `${line.method} ${line.path} -> ${String(reply.status)}`);
                assert.ok(
                    line.allowed.includes(reply.status),
                    `${role}: ${line.method} ${line.path} -> ${String(reply.status)} (${line.allowed.join(", ")})`,
                );
            }
            assert.ok(!seen.has(401), "con token válido ninguna línea responde 401");
            if (role === UserRole.READER) assert.ok(seen.has(403), "el Lector recibe 403 al escribir");
            if (role === UserRole.HOUSEHOLD_ADMIN) assert.ok(seen.has(400) || seen.has(404));
        });
    });
}
