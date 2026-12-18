import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { accountPath, oweWorld, read, seedDebt } from "./support/own-vs-owed-world.js";
import { seedCard, seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

const text = (value: unknown): string => JSON.stringify(value);

void test("R10: las cifras de un usuario no cambian por las deudas, cuentas y compras de otro, ni aun apuntando a sus ids", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const mine = await oweWorld(app.repos, ana.user.id, "De Ana");
        const figures = async () => {
            const cycle = await read(app, ana, accountPath(mine.card.id, "ciclos"));
            return {
                summary: await read(app, ana, accountPath(mine.card.id, "resumen")),
                cycle: { totals: cycle.totals, projected: cycle.projected },
                board: await read(app, ana, "/api/v1/tablero"),
            };
        };
        const before = await figures();

        const theirs = await oweWorld(app.repos, beto.user.id, "De Beto");
        await seedDebt(app.repos, {
            creditorUserId: beto.user.id,
            accountId: mine.card.id,
            amountInCents: 77_000,
            movementId: mine.dinnerId,
        });
        await seedDebt(app.repos, {
            creditorUserId: beto.user.id,
            accountId: mine.card.id,
            amountInCents: 66_000,
            purchase: { id: mine.purchase.id, count: 6, charged: 2 },
        });
        await seedDebt(app.repos, { creditorUserId: beto.user.id, accountId: theirs.card.id, amountInCents: 5_000 });

        const after = await figures();
        assert.equal(text(after.summary), text(before.summary));
        assert.equal(text(after.cycle), text(before.cycle));
        const { board } = after;
        assert.equal(text((board.owes as Row).cards), text((before.board.owes as Row).cards));
        assert.equal(text((board.accounts as Row).items), text((before.board.accounts as Row).items));
    });
});

void test("R10: administrador global y lector leen lo suyo (200, no-store) y no ven deudas ajenas", async () => {
    await withCycleWorld(async ({ app, ana, admin, lector }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const adminCard = await seedCard(app.repos, admin.user.id, { name: "Admin" });
        const readerCard = await seedCard(app.repos, lector.user.id, { name: "Lector" });
        await seedDebt(app.repos, { creditorUserId: admin.user.id, accountId: adminCard.id, amountInCents: 4_000 });
        await seedDebt(app.repos, { creditorUserId: lector.user.id, accountId: readerCard.id, amountInCents: 6_000 });
        for (const [who, card, owed] of [
            [admin, adminCard, 4_000],
            [lector, readerCard, 6_000],
        ] as const) {
            for (const tail of ["resumen", "ciclos"]) {
                const reply = await app.call("GET", accountPath(card.id, tail), who);
                assert.equal(reply.status, 200);
                assert.equal(reply.headers.get("cache-control"), "no-store");
            }
            const summary = await read(app, who, accountPath(card.id, "resumen"));
            assert.equal(summary.owedToMeInCents, owed);
            const totals = (await read(app, who, accountPath(card.id, "ciclos"))).totals as Row;
            assert.equal(totals.owedFromChargesInCents, 0);
            assert.equal(totals.owedToMeInCents, 0);
        }
        const adminSees = await app.call("GET", accountPath(world.card.id, "resumen"), admin);
        assert.equal(adminSees.status, 404);
    });
});

void test("R10: 401 sin token, 404 uniforme de cuenta ajena e inexistente y 405 con Allow", async () => {
    await withCycleWorld(async ({ app, ana, beto, admin }) => {
        const victim = await oweWorld(app.repos, beto.user.id, "Victima");
        for (const tail of ["resumen", "ciclos"]) {
            assert.equal((await app.call("GET", accountPath(victim.card.id, tail))).status, 401);
            const stranger = await app.call("GET", accountPath(victim.card.id, tail), ana);
            const ghost = await app.call("GET", accountPath(randomUUID(), tail), ana);
            const asAdmin = await app.call("GET", accountPath(victim.card.id, tail), admin);
            for (const reply of [stranger, ghost, asAdmin]) {
                assert.equal(reply.status, 404);
                assert.equal(text(reply.body), text(stranger.body));
            }
            assert.ok(!text(stranger.body).includes("Victima"));
            const post = await app.call("POST", accountPath(victim.card.id, tail), beto, {});
            assert.equal(post.status, 405);
            assert.ok((post.headers.get("allow") ?? "").includes("GET"));
        }
        assert.equal((await app.call("GET", "/api/v1/tablero")).status, 401);
        const debit = await seedDebit(app.repos, ana.user.id);
        assert.equal((await app.call("GET", accountPath(debit.id, "resumen"), beto)).status, 404);
        const intact = await read(app, beto, accountPath(victim.card.id, "resumen"));
        assert.equal(intact.owedToMeInCents, 220_000);
    });
});
