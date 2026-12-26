import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Body, Reply } from "./support/entities-support.js";
import { seedDebit, seedMovement, withCycleWorld } from "./support/statement-cycle-world.js";

const ALL = "/api/v1/movimientos";
const own = (accountId: string): string => `/api/v1/cuentas/${accountId}/movimientos`;
const text = (reply: Reply): string => JSON.stringify(reply.body);
const EXTRAS = "q=super&includeTotals=true";

void test("R8: sin token o con uno falso ambos listados responden 401 también con q e includeTotals", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const account = await seedDebit(app.repos, ana.user.id, "Propia");
        for (const path of [ALL, own(account.id)]) {
            assert.equal((await app.call("GET", `${path}?${EXTRAS}`)).status, 401);
            const forged = await fetch(`${app.baseURL}${path}?${EXTRAS}`, {
                headers: { authorization: "Bearer no-es-un-token" },
            });
            assert.equal(forged.status, 401);
        }
    });
});

void test("R8: el lector global lee sus propios movimientos y totales con 200", async () => {
    await withCycleWorld(async ({ app, lector }) => {
        const account = await seedDebit(app.repos, lector.user.id, "Lector");
        await seedMovement(app.repos, {
            accountId: account.id,
            cents: 500,
            description: "Super",
            date: "2026-12-01T18:00:00.000Z",
        });
        for (const path of [ALL, own(account.id)]) {
            const reply = await app.call("GET", `${path}?${EXTRAS}`, lector);
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.equal((reply.body.totals as Body).expenseInCents, 500);
            assert.equal(reply.body.total, 1);
        }
    });
});

void test("R8: el 404 de una cuenta ajena, inexistente o mal formada es byte a byte el mismo con y sin q e includeTotals", async () => {
    await withCycleWorld(async ({ app, ana, beto, admin }) => {
        const mine = await seedDebit(app.repos, ana.user.id, "Propia");
        const victim = await seedDebit(app.repos, beto.user.id, "Victima");
        await seedMovement(app.repos, {
            accountId: victim.id,
            cents: 5_000,
            description: "super secreto",
            date: "2026-12-01T18:00:00.000Z",
        });
        const bare = [
            await app.call("GET", `${ALL}?accountIds=${mine.id},${victim.id}`, ana),
            await app.call("GET", own(victim.id), ana),
        ];
        const variants = [
            `${ALL}?accountIds=${mine.id},${victim.id}&${EXTRAS}`,
            `${ALL}?accountIds=${mine.id},${randomUUID()}&q=zzz&includeTotals=true`,
            `${ALL}?accountIds=${mine.id},no-es-un-uuid&q=secreto&includeTotals=false`,
            `${ALL}?accountIds=${victim.id}&q=%25&includeTotals=true`,
        ];
        for (const path of variants) {
            const reply = await app.call("GET", path, ana);
            assert.equal(reply.status, 404, path);
            assert.equal(text(reply), text(bare[0]), path);
        }
        for (const id of [victim.id, randomUUID()]) {
            for (const query of ["", `?${EXTRAS}`, "?q=secreto&includeTotals=true"]) {
                const reply = await app.call("GET", `${own(id)}${query}`, ana);
                assert.equal(reply.status, 404);
                assert.equal(reply.headers.get("cache-control"), "no-store");
                assert.equal(text(reply), text(bare[1]), query);
            }
        }
        const asAdmin = await app.call("GET", `${own(victim.id)}?${EXTRAS}`, admin);
        assert.equal(asAdmin.status, 404);
        assert.equal(text(asAdmin), text(bare[1]));
        const body = text(bare[0]);
        assert.ok(!body.includes("secreto") && !body.includes("5000") && !body.includes(victim.id));
    });
});

void test("R8: dos usuarios con la misma descripción no se mezclan en resultados ni totales", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const anaAccount = await seedDebit(app.repos, ana.user.id, "Ana");
        const betoAccount = await seedDebit(app.repos, beto.user.id, "Beto");
        await seedMovement(app.repos, {
            accountId: anaAccount.id,
            cents: 100,
            description: "Super",
            date: "2026-12-01T18:00:00.000Z",
        });
        await seedMovement(app.repos, {
            accountId: betoAccount.id,
            cents: 9_000,
            description: "Super",
            date: "2026-12-01T18:00:00.000Z",
        });
        const before = text(await app.call("GET", `${ALL}?${EXTRAS}`, ana));
        for (const path of [`${ALL}?${EXTRAS}`, `${own(anaAccount.id)}?${EXTRAS}`]) {
            const reply = await app.call("GET", path, ana);
            assert.equal(reply.body.total, 1);
            assert.equal((reply.body.totals as Body).expenseInCents, 100);
        }
        await seedMovement(app.repos, {
            accountId: betoAccount.id,
            cents: 1,
            description: "Super",
            date: "2026-12-02T18:00:00.000Z",
        });
        assert.equal(text(await app.call("GET", `${ALL}?${EXTRAS}`, ana)), before);
        const theirs = await app.call("GET", `${ALL}?${EXTRAS}`, beto);
        assert.equal((theirs.body.totals as Body).expenseInCents, 9_001);
    });
});

void test("R8: el administrador global solo ve sus cuentas, 400 va antes que 404 y los demás métodos del global dan 405", async () => {
    await withCycleWorld(async ({ app, ana, beto, admin }) => {
        const mine = await seedDebit(app.repos, admin.user.id, "Admin");
        const victim = await seedDebit(app.repos, beto.user.id, "Victima");
        await seedMovement(app.repos, {
            accountId: mine.id,
            cents: 300,
            description: "Super",
            date: "2026-12-01T18:00:00.000Z",
        });
        await seedMovement(app.repos, {
            accountId: victim.id,
            cents: 700,
            description: "Super",
            date: "2026-12-01T18:00:00.000Z",
        });
        const reply = await app.call("GET", `${ALL}?${EXTRAS}`, admin);
        assert.equal(reply.status, 200);
        assert.equal((reply.body.totals as Body).expenseInCents, 300);
        assert.equal((await app.call("GET", `${ALL}?accountIds=${victim.id}&q=`, ana)).status, 400);
        assert.equal((await app.call("GET", `${own(victim.id)}?includeTotals=nope`, ana)).status, 400);
        const put = await app.call("PUT", `${ALL}?${EXTRAS}`, ana, {});
        assert.equal(put.status, 405);
        assert.equal(put.headers.get("allow"), "GET, HEAD");
    });
});
