import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import { GLOBAL_ADMIN_ID, OWNER_ID, STRANGER_ID, ctx, installmentWorld } from "./support/installment-world.js";

const PAGE = { page: 1, limit: 50 } as const;

void test("R8: el dueno consulta una compra con contadores y deuda restante actualizados", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    await world.pay(ctx(OWNER_ID), purchase.id);
    await world.advance(ctx(OWNER_ID), purchase.id, 2);
    const found = await world.get(ctx(OWNER_ID), purchase.id);
    assert.equal(found.paidInstallments, 1);
    assert.equal(found.advancedInstallments, 2);
    assert.equal(found.remainingInstallments, 3);
    assert.equal(found.remainingDebt.amountInCents, 3_000);
});

void test("R9: consultar una compra ajena, del administrador global, inexistente o mal formada es NotFoundError", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id);
    for (const actor of [ctx(STRANGER_ID), ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN)]) {
        await assert.rejects(world.get(actor, purchase.id), NotFoundError);
    }
    for (const id of [world.newId(), "no-es-uuid"]) {
        await assert.rejects(world.get(ctx(OWNER_ID), id), NotFoundError);
    }
});

void test("R8: el listado filtra por activa, ordena por defecto createdAt descendente y pagina", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const first = await world.seedPurchase(card.id, { monthlyPaymentInCents: 1_000 });
    const second = await world.seedPurchase(card.id, { monthlyPaymentInCents: 3_000 });
    const third = await world.seedPurchase(card.id, { monthlyPaymentInCents: 2_000 });
    await world.cancel(ctx(OWNER_ID), second.id);

    const all = await world.list(ctx(OWNER_ID), { accountId: card.id, query: PAGE });
    assert.deepEqual(
        all.items.map((item) => item.purchase.id),
        [third.id, second.id, first.id],
    );
    const active = await world.list(ctx(OWNER_ID), { accountId: card.id, active: true, query: PAGE });
    assert.deepEqual(active.items.map((item) => item.purchase.id).sort(), [first.id, third.id].sort());
    assert.equal(active.total, 2);
    const inactive = await world.list(ctx(OWNER_ID), { accountId: card.id, active: false, query: PAGE });
    assert.deepEqual(
        inactive.items.map((item) => item.purchase.id),
        [second.id],
    );
    const byMonthly = await world.list(ctx(OWNER_ID), {
        accountId: card.id,
        query: { page: 1, limit: 2, sortBy: "monthlyPaymentInCents", order: "asc" },
    });
    assert.deepEqual(
        byMonthly.items.map((item) => item.purchase.monthlyPayment.amountInCents),
        [1_000, 2_000],
    );
    assert.equal(byMonthly.total, 3);
});

void test("R8, R9: el listado aisla por cuenta y rechaza cuentas ajenas o inexistentes con NotFoundError", async () => {
    const world = await installmentWorld();
    const mine = await world.account(OWNER_ID);
    const other = await world.account(OWNER_ID);
    const foreign = await world.account(STRANGER_ID);
    const inMine = await world.seedPurchase(mine.id);
    await world.seedPurchase(other.id);
    await world.seedPurchase(foreign.id);
    const page = await world.list(ctx(OWNER_ID), { accountId: mine.id, query: PAGE });
    assert.deepEqual(
        page.items.map((item) => item.purchase.id),
        [inMine.id],
    );
    for (const accountId of [foreign.id, world.newId(), "no-es-uuid"]) {
        await assert.rejects(world.list(ctx(OWNER_ID), { accountId, query: PAGE }), NotFoundError);
    }
    await assert.rejects(
        world.list(ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN), { accountId: mine.id, query: PAGE }),
        NotFoundError,
    );
});
