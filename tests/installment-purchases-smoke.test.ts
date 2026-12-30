import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";

void test("R18: el flujo completo de compras a plazos sobre el servidor real en memoria", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card(world.ana, 20_000);
        const debit = await world.card(world.ana, 0, AccountType.DEBIT);

        assert.equal((await app.call("POST", INSTALLMENT_PURCHASES, world.ana, {})).status, 400);
        assert.equal((await world.create(world.ana, debit.id)).status, 422);
        assert.equal((await world.create(world.beto, card.id)).status, 422);

        const created = await world.create(world.ana, card.id, {
            totalAmountInCents: 9_000,
            totalInstallments: 3,
            monthlyPaymentInCents: 3_000,
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = String(created.body.id);
        assert.deepEqual([created.body.paidInstallments, created.body.remainingDebtInCents], [1, 6_000]);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 3_000);
        assert.equal((await world.account(world.ana, card.id)).body.installmentReservedInCents, 6_000);
        assert.equal(created.body.status, "ACTIVE");

        assert.equal((await world.advance(world.ana, id, { count: 5 })).status, 409);
        const advanced = await world.advance(world.ana, id, { count: 1 });
        assert.equal(advanced.status, 200);
        assert.equal((advanced.body.purchase as Body).advancedInstallments, 1);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 6_000);

        // Una tarjeta sin crédito para la deuda total rechaza el alta y no deja compra ni reserva.
        const before = (await world.get(world.ana, id)).body;
        const atLimit = await world.card(world.ana, 2_000);
        const blocked = await world.create(world.ana, atLimit.id, {
            totalAmountInCents: 3_000,
            totalInstallments: 1,
            monthlyPaymentInCents: 3_000,
        });
        assert.equal(blocked.status, 409);
        assert.equal((await world.list(world.ana, atLimit.id)).body.total, 0);
        assert.equal((await world.account(world.ana, atLimit.id)).body.installmentReservedInCents, 0);
        assert.deepEqual((await world.get(world.ana, id)).body, before);

        const settled = await world.advance(world.ana, id, { count: 1 });
        assert.equal(settled.status, 200);
        assert.equal((settled.body.purchase as Body).active, false);
        assert.equal((settled.body.purchase as Body).status, "SETTLED");

        const other = String(
            (
                await world.purchase(card.id, {
                    totalAmountInCents: 2_000,
                    totalInstallments: 2,
                    monthlyPaymentInCents: 1_000,
                })
            ).id,
        );
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 10_000);
        assert.equal((await world.cancel(world.beto, other, {})).status, 404);
        const cancelled = await world.cancel(world.ana, other, {});
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.active, false);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 9_000);
        assert.equal((await world.account(world.ana, card.id)).body.installmentReservedInCents, 0);
        const rows = (await world.movements(world.ana, card.id)).filter((row) => row.type === "INCOME");
        assert.deepEqual(
            rows.map((row) => [row.amountInCents, row.description]),
            [[1_000, "Reembolso: Laptop"]],
        );

        const editable = String((await world.purchase(card.id)).id);
        const body = { totalAmountInCents: 4_000, totalInstallments: 4, description: "Monitor" };
        const simulated = await app.call("POST", `${INSTALLMENT_PURCHASES}/${editable}/simular`, world.ana, body);
        const edited = await app.call("PATCH", `${INSTALLMENT_PURCHASES}/${editable}`, world.ana, body);
        assert.equal(edited.status, 200, JSON.stringify(edited.body));
        assert.deepEqual(simulated.body, edited.body);
        assert.equal(edited.body.cardDebtChangeInCents, -2_000);
        assert.equal((await world.account(world.ana, card.id)).body.installmentReservedInCents, 3_000);
        assert.equal((await world.cancel(world.ana, editable, {})).status, 200);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 9_000);

        const listed = await world.list(world.ana, card.id, "activa=false");
        assert.equal(listed.body.total, 3);
        assert.equal((await world.list(world.beto, card.id)).status, 404);
    });
});
