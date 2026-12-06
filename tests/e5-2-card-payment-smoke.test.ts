import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { rows } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";

// El reloj de la app es el 11 de diciembre de 2026: los pagos llevan fecha explicita para que el reporte no dependa del dia real.
const DECEMBER = "2026-12-05T12:00:00Z";

void test("R16: el flujo completo de abonos a tarjeta sobre el servidor real en memoria", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const card = await world.card(world.ana, 0);
        const otherCard = await world.card(world.ana, 0);
        const debit = await world.debit(world.ana, 200_000);
        const foreignDebit = await world.debit(world.beto, 200_000);
        const spend = await app.call("POST", `/api/v1/accounts/${card.id}/movements`, world.ana, {
            type: "EXPENSE",
            amountInCents: 40_000,
            category: "GROCERIES",
            description: "super",
        });
        assert.equal(spend.status, 201);
        const purchase = String((await world.purchase(card.id, { totalAmountInCents: 6_000 })).id);
        const summary = async () => (await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.ana)).body;

        const partial = await world.pay(world.ana, card.id, {
            sourceAccountId: debit.id,
            amountInCents: 15_000,
            date: DECEMBER,
        });
        assert.equal(partial.status, 201, JSON.stringify(partial.body));
        assert.deepEqual(partial.body.sourceAccount, { accountId: debit.id, balanceInCents: 185_000 });
        assert.equal((await summary()).balanceInCents, 25_000);

        const over = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 25_001 });
        assert.equal(over.status, 409);
        assert.equal((await summary()).balanceInCents, 25_000);

        const foreignSource = await world.pay(world.ana, card.id, {
            sourceAccountId: foreignDebit.id,
            amountInCents: 1,
        });
        assert.equal(foreignSource.status, 404);
        const cardAsSource = await world.pay(world.ana, card.id, { sourceAccountId: otherCard.id, amountInCents: 1 });
        assert.equal(cardAsSource.status, 409);

        const full = await world.pay(world.ana, card.id, {
            sourceAccountId: debit.id,
            amountInCents: 25_000,
            date: DECEMBER,
        });
        assert.equal(full.status, 201);
        assert.deepEqual(
            [(full.body.card as Body).balanceInCents, (full.body.card as Body).installmentReservedInCents],
            [0, 6_000],
        );
        assert.equal(
            (await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 1 })).status,
            409,
        );

        const history = await world.payments(world.ana, card.id);
        assert.deepEqual(
            [history.status, history.body.total, rows(history.body).map((row) => row.amountInCents)],
            [200, 2, [25_000, 15_000]],
        );

        const now = await summary();
        assert.deepEqual([now.balanceInCents, now.totalDebtInCents, now.installmentDebtInCents], [0, 6_000, 6_000]);
        const cutoffs = (await app.call("GET", "/api/v1/cuentas/cortes", world.ana)).body as unknown as Body[];
        assert.equal(cutoffs.find((row) => row.accountId === card.id)?.balanceInCents, 0);
        const report = (await app.call("GET", "/api/v1/reportes/mensual", world.ana)).body.data as Body;
        assert.equal((report.cardPayments as Body).totalInCents, 40_000);
        assert.equal(report.totalIncomeInCents, 0);

        const charged = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 1 });
        assert.equal(charged.status, 409);
        assert.equal((await app.call("POST", `/api/v1/compras-plazos/${purchase}/pagar`, world.ana, {})).status, 200);
        assert.equal((await summary()).balanceInCents, 1_000);
        assert.equal((await world.payments(world.beto, card.id)).status, 404);
        assert.equal(
            (await world.pay(world.admin, card.id, { sourceAccountId: debit.id, amountInCents: 1 })).status,
            404,
        );
    });
});
