import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";

void test("R5: un pago total no toca la compra a plazos, su reserva ni su calendario; el siguiente cargo suma la mensualidad completa", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const card = await world.card(world.ana, 0);
        const debit = await world.debit(world.ana, 100_000);
        const spend = await app.call("POST", `/api/v1/accounts/${card.id}/movements`, world.ana, {
            type: "EXPENSE",
            amountInCents: 3_000,
            category: "GROCERIES",
            description: "super",
        });
        assert.equal(spend.status, 201);
        const purchase = String((await world.purchase(card.id, { totalAmountInCents: 6_000 })).id);
        const before = (await world.get(world.ana, purchase)).body;
        const reservedBefore = (await world.account(world.ana, card.id)).body.installmentReservedInCents;
        assert.equal(reservedBefore, 6_000);

        const paid = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 3_000 });
        assert.equal(paid.status, 201, JSON.stringify(paid.body));
        assert.deepEqual(
            [(paid.body.card as Body).balanceInCents, (paid.body.card as Body).installmentReservedInCents],
            [0, 6_000],
        );
        assert.deepEqual((await world.get(world.ana, purchase)).body, before);

        const charged = await world.app.call("POST", `/api/v1/compras-plazos/${purchase}/pagar`, world.ana);
        assert.equal(charged.status, 200, JSON.stringify(charged.body));
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [1_000, 5_000]);

        const again = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 1_000 });
        assert.equal(again.status, 201);
        const settled = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([settled.balanceInCents, settled.installmentReservedInCents], [0, 5_000]);
    });
});

void test("R4/R5: con reserva y deuda cero el pago es 409 y la reserva no se paga por esta ruta", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card(world.ana, 0);
        const debit = await world.debit();
        await world.purchase(card.id, { totalAmountInCents: 6_000 });
        const reply = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 1_000 });
        assert.equal(reply.status, 409);
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [0, 6_000]);
    });
});
