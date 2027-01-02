import { test } from "node:test";
import assert from "node:assert/strict";
import { bulkWorld, rowsOf } from "./support/bulk-collection.js";
import { withDebtWorld } from "./support/personal-debt-http.js";

void test("R16: vista, cobro por tarjeta, cobro del resto y repeticion sobre el servidor real en memoria", async () => {
    await withDebtWorld(async (w) => {
        const world = await bulkWorld(w);
        await world.debtFrom(world.card, 250);
        await world.installmentDebt(1_000);
        await w.ok(
            w.create(w.ana, {
                contactId: world.contact,
                concept: "Prestamo",
                amountInCents: 400,
                source: { type: "CASH_LOAN", accountId: world.debit },
            }),
        );
        const balance = await w.balance(w.ana, world.debit);

        const view = await world.view();
        assert.equal(view.count, 3);
        assert.equal(view.remainingInCents, 1_650);
        const card = rowsOf(view, "byAccount").find((row) => row.accountId === world.card);
        assert.equal(card?.remainingInCents, 1_250);

        const first = await world.send({
            accountId: world.debit,
            amountInCents: card.remainingInCents,
            snapshot: card.snapshot,
            creditorAccountId: world.card,
        });
        assert.equal(first.status, 201, JSON.stringify(first.body));

        const remaining = await world.view();
        assert.equal(remaining.remainingInCents, 400);
        const key = { "Idempotency-Key": "smoke-lote-0001" };
        const body = { accountId: world.debit, amountInCents: 400, snapshot: remaining.snapshot };
        const second = await world.send(body, key);
        assert.equal(second.status, 201, JSON.stringify(second.body));
        const repeated = await world.send(body, key);
        assert.equal(repeated.status, 200);
        assert.equal(repeated.headers.get("idempotent-replayed"), "true");
        assert.deepEqual(repeated.body, second.body);

        assert.equal((await world.view()).count, 0);
        assert.equal(await w.balance(w.ana, world.debit), balance + 1_650);
    });
});
