import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";

void test("R6: sin token 401 y lector 403 en POST pero 200 en GET", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card();
        const debit = await world.debit();
        const body = { sourceAccountId: debit.id, amountInCents: 100 };
        assert.equal((await world.pay(undefined, card.id, body)).status, 401);
        assert.equal((await world.payments(undefined, card.id)).status, 401);
        assert.equal((await world.pay(world.lector, card.id, body)).status, 403);
        assert.equal((await world.payments(world.lector, (await world.card(world.lector)).id)).status, 200);
        assert.deepEqual(await world.balances(world.ana, [card.id, debit.id]), [100_000, 500_000]);
    });
});

void test("R6: tarjeta u origen ajeno, inexistente o mal formado dan 404 uniforme, tambien al administrador global, y la victima queda intacta", async () => {
    await withCardPaymentWorld(async (world) => {
        const victimCard = await world.card(world.ana);
        const victimDebit = await world.debit(world.ana);
        const attackerCard = await world.card(world.beto);
        const attackerDebit = await world.debit(world.beto);
        const before = await world.balances(world.ana, [victimCard.id, victimDebit.id]);
        const rows = await world.movementIds(world.ana, victimDebit.id);

        const attempts = [
            [world.beto, victimCard.id, attackerDebit.id],
            [world.beto, attackerCard.id, victimDebit.id],
            [world.beto, victimCard.id, victimDebit.id],
            [world.admin, victimCard.id, victimDebit.id],
            [world.beto, randomUUID(), attackerDebit.id],
            [world.beto, attackerCard.id, randomUUID()],
            [world.beto, "no-es-uuid", attackerDebit.id],
        ] as const;
        const messages = new Set<string>();
        for (const [who, cardId, sourceAccountId] of attempts) {
            const reply = await world.pay(who, cardId, { sourceAccountId, amountInCents: 100 });
            assert.equal(reply.status, 404, `${cardId} ${sourceAccountId}`);
            assert.equal(errorCode(reply), "not_found");
            messages.add(JSON.stringify(reply.body));
        }
        assert.equal(messages.size, 1);

        for (const who of [world.beto, world.admin]) {
            assert.equal((await world.payments(who, victimCard.id)).status, 404);
        }
        assert.deepEqual(await world.balances(world.ana, [victimCard.id, victimDebit.id]), before);
        assert.deepEqual(await world.movementIds(world.ana, victimDebit.id), rows);
        assert.equal((await world.balances(world.beto, [attackerDebit.id]))[0], 500_000);
    });
});
