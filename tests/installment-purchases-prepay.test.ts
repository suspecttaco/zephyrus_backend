import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import type { InstallmentHttpWorld } from "./support/installment-http.js";

const PLAN = { totalAmountInCents: 3_000, totalInstallments: 10, monthlyPaymentInCents: 300 };

async function snapshot(world: InstallmentHttpWorld, accountId: string, purchaseId: string) {
    const account = (await world.account(world.ana, accountId)).body;
    return {
        purchase: (await world.get(world.ana, purchaseId)).body,
        balance: account.balanceInCents,
        reserved: account.installmentReservedInCents,
        available: account.availableCreditInCents,
        movements: (await world.movements(world.ana, accountId)).length,
    };
}

void test("R2/R6: adelanto de 2600 sobre 3000/10 deja 8 adelantadas, abono de 200 y deuda de 400", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const created = await world.purchase(card.id, PLAN);
        const id = String(created.id);
        const before = await snapshot(world, card.id, id);
        assert.equal(before.reserved, 3_000);

        const reply = await world.advance(world.ana, id, { amountInCents: 2_600 });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const purchase = reply.body.purchase as Record<string, unknown>;
        assert.deepEqual(
            [
                purchase.remainingInstallments,
                purchase.advancedInstallments,
                purchase.partialPaidInCents,
                purchase.remainingDebtInCents,
                purchase.nextChargeAmountInCents,
                purchase.status,
            ],
            [2, 8, 200, 400, 300, "ACTIVE"],
        );
        const movement = reply.body.movement as Record<string, unknown>;
        assert.deepEqual(
            [movement.type, movement.amountInCents, movement.description],
            ["EXPENSE", 2_600, "Adelanto por monto: Laptop"],
        );

        const after = await snapshot(world, card.id, id);
        assert.deepEqual(after.purchase, purchase);
        assert.deepEqual(
            [after.balance, after.reserved, after.available, after.movements],
            [2_600, 400, before.available, before.movements + 1],
        );
    });
});

void test("R2: el adelanto por monto no mueve nextChargeDate y el credito disponible no cambia", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const created = await world.purchase(card.id, PLAN);
        const reply = await world.advance(world.ana, String(created.id), { amountInCents: 1 });
        assert.equal(reply.status, 200);
        const purchase = reply.body.purchase as Record<string, unknown>;
        assert.equal(purchase.nextChargeDate, created.nextChargeDate);
        assert.deepEqual([purchase.partialPaidInCents, purchase.remainingInstallments], [1, 10]);
        assert.equal(purchase.remainingDebtInCents, 2_999);
    });
});

void test("R1/R3: abonos acumulados 250 + 250 dejan una adelantada y 200 de abono", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id, PLAN)).id);
        await world.advance(world.ana, id, { amountInCents: 250 });
        const second = await world.advance(world.ana, id, { amountInCents: 250 });
        const purchase = second.body.purchase as Record<string, unknown>;
        assert.deepEqual(
            [purchase.advancedInstallments, purchase.partialPaidInCents, purchase.remainingDebtInCents],
            [1, 200, 2_500],
        );
    });
});

void test("R3: el maximo exacto deja una sola mensualidad y un centavo mas es 409 sin cambios", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id, PLAN)).id);
        const before = await snapshot(world, card.id, id);
        const over = await world.advance(world.ana, id, { amountInCents: 2_701 });
        assert.equal(over.status, 409);
        assert.equal(errorCode(over), "conflict");
        assert.deepEqual(await snapshot(world, card.id, id), before);

        const exact = await world.advance(world.ana, id, { amountInCents: 2_700 });
        assert.equal(exact.status, 200);
        const purchase = exact.body.purchase as Record<string, unknown>;
        assert.deepEqual(
            [purchase.remainingInstallments, purchase.partialPaidInCents, purchase.status],
            [1, 0, "ACTIVE"],
        );
    });
});

void test("R3: con una sola mensualidad restante cualquier monto es 409 y liquidar es adelantar por count", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id, PLAN)).id);
        assert.equal((await world.advance(world.ana, id, { amountInCents: 2_700 })).status, 200);
        const before = await snapshot(world, card.id, id);
        assert.equal((await world.advance(world.ana, id, { amountInCents: 1 })).status, 409);
        assert.deepEqual(await snapshot(world, card.id, id), before);
        const settle = await world.advance(world.ana, id, { count: 1 });
        assert.equal(settle.status, 200);
        assert.equal((settle.body.purchase as Record<string, unknown>).status, "SETTLED");
    });
});

void test("R5: adelantar por count con abono cuesta m * count - p y deja p = 0", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id, PLAN)).id);
        await world.advance(world.ana, id, { amountInCents: 250 });
        const reply = await world.advance(world.ana, id, { count: 3 });
        assert.equal(reply.status, 200);
        assert.equal((reply.body.movement as Record<string, unknown>).amountInCents, 650);
        const purchase = reply.body.purchase as Record<string, unknown>;
        assert.deepEqual(
            [purchase.partialPaidInCents, purchase.remainingInstallments, purchase.remainingDebtInCents],
            [0, 7, 2_100],
        );
        const account = (await world.account(world.ana, card.id)).body;
        assert.equal(account.installmentReservedInCents, 2_100);
    });
});

void test("R2: cuerpo vacio, ambas claves, extras, decimal, cero y negativo son 400 sin cambios", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id, PLAN)).id);
        const before = await snapshot(world, card.id, id);
        for (const body of [
            {},
            { count: 1, amountInCents: 100 },
            { amountInCents: 100, extra: true },
            { amountInCents: 10.5 },
            { amountInCents: 0 },
            { amountInCents: -100 },
            { amountInCents: "100" },
        ]) {
            const reply = await world.advance(world.ana, id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.equal(errorCode(reply), "invalid_request");
        }
        assert.deepEqual(await snapshot(world, card.id, id), before);
    });
});

void test("R4: compra cancelada o liquidada es 409; ajena e inexistente son 404 uniformes", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const cancelled = String((await world.purchase(card.id, PLAN)).id);
        await world.cancel(world.ana, cancelled);
        assert.equal((await world.advance(world.ana, cancelled, { amountInCents: 100 })).status, 409);

        const settled = String((await world.purchase(card.id, PLAN)).id);
        await world.advance(world.ana, settled, { count: 10 });
        assert.equal((await world.advance(world.ana, settled, { amountInCents: 100 })).status, 409);

        const live = String((await world.purchase(card.id, PLAN)).id);
        const foreign = await world.advance(world.beto, live, { amountInCents: 100 });
        const missing = await world.advance(world.ana, "00000000-0000-4000-8000-000000000000", {
            amountInCents: 100,
        });
        assert.deepEqual([foreign.status, missing.status], [404, 404]);
        assert.deepEqual(foreign.body, missing.body);
        assert.equal((await world.advance(undefined, live, { amountInCents: 100 })).status, 401);
    });
});

void test("R4: 400 antes que 404 en una compra ajena", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const live = String((await world.purchase(card.id, PLAN)).id);
        assert.equal((await world.advance(world.beto, live, { amountInCents: 0 })).status, 400);
    });
});

void test("R8: cancelar tras adelantar 2600 reembolsa 2600 y deja reserva 0 y saldo previo", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id, PLAN)).id);
        await world.advance(world.ana, id, { amountInCents: 2_600 });
        const cancelled = await world.cancel(world.ana, id);
        assert.equal(cancelled.status, 200);
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [0, 0]);
        const refund = (await world.movements(world.ana, card.id)).find((m) => m.type === "INCOME");
        assert.equal(refund?.amountInCents, 2_600);
    });
});
