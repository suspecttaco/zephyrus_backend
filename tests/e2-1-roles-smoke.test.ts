import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { E21_LINES } from "./support/legacy-role-routes.js";

const EXPECTED = [200, 400, 401, 403];

void test("las 4 líneas de E2.1 responden 401 sin token", async () => {
    await withEntities(async (app) => {
        for (const line of E21_LINES) {
            const reply = await app.call(line.method, line.path, undefined, line.body);
            assert.equal(reply.status, 401, `${line.method} ${line.path}`);
        }
    });
});

for (const role of [UserRole.HOUSEHOLD_ADMIN, UserRole.MEMBER, UserRole.READER]) {
    void test(`las 4 líneas de E2.1 devuelven un código esperado y ningún 5xx con rol ${role}`, async () => {
        await withEntities(async (app) => {
            const actor: Actor = await app.actor(role);
            const seen = new Set<number>();
            for (const line of E21_LINES) {
                const reply = await app.call(line.method, line.path, actor, line.body);
                seen.add(reply.status);
                assert.ok(reply.status < 500, `${line.method} ${line.path} -> ${String(reply.status)}`);
                assert.ok(
                    EXPECTED.includes(reply.status),
                    `${role}: ${line.method} ${line.path} -> ${String(reply.status)}`,
                );
            }
            assert.deepEqual([...seen], [400], "con token y sin hogar válido las cuatro líneas responden 400");
        });
    });
}

void test("las consultas del smoke de E2.1 con un hogar real responden 200 y con uno ajeno 403", async () => {
    await withEntities(async (app) => {
        const owner = await app.actor();
        const stranger = await app.actor();
        const group = await app.seedGroup(owner.user);
        const filters = [
            `/api/v1/gastos?grupo=${group.id}&mes=1`,
            `/api/v1/gastos?grupo=${group.id}&page=1&limit=10&sortBy=id&order=DESC`,
            `/api/v1/liquidaciones?grupo=${group.id}&pendiente=true`,
            `/api/v1/liquidaciones?grupo=${group.id}&page=1&limit=10&sortBy=id&order=DESC`,
        ];
        for (const url of filters) {
            assert.equal((await app.call("GET", url, owner)).status, 200, url);
            assert.equal((await app.call("GET", url, stranger)).status, 403, url);
            assert.equal((await app.call("GET", url)).status, 401, url);
        }
    });
});
