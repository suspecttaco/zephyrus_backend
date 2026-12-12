import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Reply } from "./support/entities-support.js";
import { seedDebit, seedMovement, withCycleWorld } from "./support/statement-cycle-world.js";

const ALL = "/api/v1/movimientos";
const text = (reply: Reply): string => JSON.stringify(reply.body);

void test("R6: sin token o con un token invalido responde 401", async () => {
    await withCycleWorld(async ({ app }) => {
        assert.equal((await app.call("GET", ALL)).status, 401);
        const forged = await fetch(`${app.baseURL}${ALL}`, { headers: { authorization: "Bearer no-es-un-token" } });
        assert.equal(forged.status, 401);
    });
});

void test("R6: el lector global lee sus propios movimientos con 200", async () => {
    await withCycleWorld(async ({ app, lector }) => {
        const account = await seedDebit(app.repos, lector.user.id, "Lector");
        const movement = await seedMovement(app.repos, { accountId: account.id, date: "2026-12-01T18:00:00.000Z" });
        const reply = await app.call("GET", ALL, lector);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(
            (reply.body.data as { id: string }[]).map((row) => row.id),
            [movement.id],
        );
    });
});

void test("R6: un id ajeno, inexistente o mal formado mezclado con propios responde el mismo 404 sin datos parciales", async () => {
    await withCycleWorld(async ({ app, ana, beto, admin }) => {
        const own = await seedDebit(app.repos, ana.user.id, "Propia");
        const victim = await seedDebit(app.repos, beto.user.id, "Victima");
        await seedMovement(app.repos, { accountId: own.id, date: "2026-12-01T18:00:00.000Z" });
        await seedMovement(app.repos, { accountId: victim.id, date: "2026-12-01T18:00:00.000Z", cents: 5_000 });
        const before = text(await app.call("GET", ALL, beto));

        const foreign = await app.call("GET", `${ALL}?accountIds=${own.id},${victim.id}`, ana);
        const ghost = await app.call("GET", `${ALL}?accountIds=${own.id},${randomUUID()}`, ana);
        const malformed = await app.call("GET", `${ALL}?accountIds=${own.id},no-es-un-uuid`, ana);
        const onlyForeign = await app.call("GET", `${ALL}?accountIds=${victim.id}`, ana);
        const asAdmin = await app.call("GET", `${ALL}?accountIds=${victim.id}`, admin);
        await seedMovement(app.repos, { accountId: victim.id, date: "2026-12-02T18:00:00.000Z", cents: 9_999 });
        const afterChange = await app.call("GET", `${ALL}?accountIds=${own.id},${victim.id}`, ana);

        for (const reply of [foreign, ghost, malformed, onlyForeign, asAdmin, afterChange]) {
            assert.equal(reply.status, 404);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.equal(text(reply), text(foreign));
        }
        assert.equal((foreign.body.error as { code: string }).code, "not_found");
        assert.ok(!text(foreign).includes(victim.id));
        assert.ok(!text(foreign).includes("Victima"));
        const stillOwn = await app.call("GET", `${ALL}?accountIds=${own.id}`, admin);
        assert.equal(stillOwn.status, 404);
        assert.equal(text(await app.call("GET", ALL, beto)).includes("9999"), true);
        assert.notEqual(text(await app.call("GET", ALL, beto)), before);
    });
});

void test("R6: el administrador global solo ve sus propias cuentas y el orden de comprobacion es 400 antes que 404", async () => {
    await withCycleWorld(async ({ app, ana, beto, admin }) => {
        const mine = await seedDebit(app.repos, admin.user.id, "Admin");
        const victim = await seedDebit(app.repos, beto.user.id, "Victima");
        await seedMovement(app.repos, { accountId: mine.id, date: "2026-12-01T18:00:00.000Z" });
        await seedMovement(app.repos, { accountId: victim.id, date: "2026-12-01T18:00:00.000Z" });
        const own = await app.call("GET", ALL, admin);
        assert.equal(own.status, 200);
        assert.equal((own.body.data as unknown[]).length, 1);
        const invalidFirst = await app.call("GET", `${ALL}?accountIds=${victim.id}&limit=0`, ana);
        assert.equal(invalidFirst.status, 400);
        const unknownFirst = await app.call("GET", `${ALL}?accountIds=${randomUUID()}&nope=1`, ana);
        assert.equal(unknownFirst.status, 400);
    });
});

void test("R6: los demas metodos responden 405 con Allow GET, HEAD", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, ALL, ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD", method);
        }
        const head = await fetch(`${app.baseURL}${ALL}`, {
            method: "HEAD",
            headers: { authorization: `Bearer ${ana.token}` },
        });
        assert.equal(head.status, 200);
    });
});
