import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor, Body } from "./support/entities-support.js";
import { fund } from "./support/dashboard-world.js";
import { seedCard, seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";
import type { CycleHttpWorld } from "./support/statement-cycle-world.js";
import { DEC_20 } from "./support/statement-payable-world.js";

const totals = (body: Body): Body => body.totals as Body;
const statement = (row: Body) => [row.statementBalanceInCents, row.statementPaidInCents, row.payableInCents];

async function spend(w: CycleHttpWorld, who: Actor, accountId: string, cents: number, date: string): Promise<void> {
    const reply = await w.app.call("POST", `/api/v1/cuentas/${accountId}/movimientos`, who, {
        type: "EXPENSE",
        amountInCents: cents,
        category: "ENTERTAINMENT",
        description: "Compra",
        date,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
}

async function cycle(w: CycleHttpWorld, who: Actor, accountId: string, cutOffDate: string): Promise<Body> {
    const reply = await w.app.call("GET", `/api/v1/cuentas/${accountId}/ciclos?cutOffDate=${cutOffDate}`, who);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
}

void test("R15: the human's case: the last closed cycle has a zero payable and the others have null", async () => {
    await withCycleWorld(async (w) => {
        const card = await seedCard(w.repos, w.ana.user.id, { name: "BBVA Azul", cutOffDay: 6 });
        await spend(w, w.ana, card.id, 100_000, "2026-12-10T19:00:00.000Z");
        await spend(w, w.ana, card.id, 82_483, "2026-12-18T19:00:00.000Z");
        const closed = await cycle(w, w.ana, card.id, "2026-12-06");
        assert.equal((closed.cycle as Body).status, "CLOSED");
        assert.deepEqual(statement(totals(closed)), [0, 0, 0]);
        assert.equal((closed.cycle as Body).paymentDueDate, "2026-12-26");
        const current = await cycle(w, w.ana, card.id, "2027-01-06");
        assert.equal((current.cycle as Body).status, "CURRENT");
        assert.deepEqual(statement(totals(current)), [null, null, null]);
        assert.equal(totals(current).chargesInCents, 182_483);
        const older = await cycle(w, w.ana, card.id, "2026-11-06");
        assert.deepEqual(statement(totals(older)), [null, null, null]);
        const future = await cycle(w, w.ana, card.id, "2027-02-06");
        assert.equal((future.cycle as Body).status, "FUTURE");
        assert.deepEqual(statement(totals(future)), [null, null, null]);
    }, DEC_20);
});

void test("R15 R4: a partial payment shows in the closed cycle and agrees with GET /cuentas/cortes", async () => {
    await withCycleWorld(async (w) => {
        const card = await seedCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
        const debit = await fund(w.repos, await seedDebit(w.repos, w.ana.user.id), 500_000);
        await spend(w, w.ana, card.id, 100_000, "2026-11-20T19:00:00.000Z");
        await spend(w, w.ana, card.id, 30_000, "2026-12-10T19:00:00.000Z");
        const paid = await w.app.call("POST", `/api/v1/cuentas/${debit.id}/movimientos`, w.ana, {
            type: "TRANSFER",
            destinationAccountId: card.id,
            amountInCents: 40_000,
            description: "Pago de tarjeta",
            date: "2026-12-15T19:00:00.000Z",
        });
        assert.equal(paid.status, 201, JSON.stringify(paid.body));
        const closed = await cycle(w, w.ana, card.id, "2026-12-06");
        assert.deepEqual(statement(totals(closed)), [100_000, 40_000, 60_000]);
        const cutoffs = (await w.app.call("GET", "/api/v1/cuentas/cortes", w.ana)).body as unknown as Body[];
        const row = cutoffs.find((entry) => entry.accountId === card.id) ?? assert.fail("row");
        assert.deepEqual(statement(totals(closed)), [
            row.statementBalanceInCents,
            row.statementPaidInCents,
            row.payableInCents,
        ]);
    }, DEC_20);
});

void test("R15 R9: the statement balance equals the closed cycle charges and the unbilled amount the current cycle charges", async () => {
    await withCycleWorld(async (w) => {
        const card = await seedCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
        await spend(w, w.ana, card.id, 100_000, "2026-11-20T19:00:00.000Z");
        await spend(w, w.ana, card.id, 30_000, "2026-12-10T19:00:00.000Z");
        const closed = totals(await cycle(w, w.ana, card.id, "2026-12-06"));
        const current = totals(await cycle(w, w.ana, card.id, "2027-01-06"));
        const cutoffs = (await w.app.call("GET", "/api/v1/cuentas/cortes", w.ana)).body as unknown as Body[];
        const row = cutoffs.find((entry) => entry.accountId === card.id) ?? assert.fail("row");
        assert.equal(closed.chargesInCents, row.statementBalanceInCents);
        assert.equal(current.chargesInCents, row.unbilledInCents);
    }, DEC_20);
});

void test("R15 R10: the same instant belongs to the closed cycle in Mazatlan and not in Mexico City", async () => {
    await withCycleWorld(async (w) => {
        const zone = await w.app.call("PATCH", `/api/v1/usuarios/${w.ana.user.id}/preferencias`, w.ana, {
            timeZone: "America/Mazatlan",
        });
        assert.equal(zone.status, 200, JSON.stringify(zone.body));
        const instant = "2026-12-18T06:30:00.000Z";
        const inMazatlan = await seedCard(w.repos, w.ana.user.id, { cutOffDay: 18 });
        const inMexico = await seedCard(w.repos, w.beto.user.id, { cutOffDay: 18 });
        await spend(w, w.ana, inMazatlan.id, 4_000, instant);
        await spend(w, w.beto, inMexico.id, 4_000, instant);
        assert.deepEqual(statement(totals(await cycle(w, w.ana, inMazatlan.id, "2026-12-18"))), [4_000, 0, 4_000]);
        assert.deepEqual(statement(totals(await cycle(w, w.beto, inMexico.id, "2026-12-18"))), [0, 0, 0]);
    }, DEC_20);
});
