import { test } from "node:test";
import assert from "node:assert/strict";
import { civilToIso } from "../src/domain/civil-date.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { InstallmentCycleChargedError, InvalidInstallmentPurchaseError } from "../src/domain/errors.js";
import { CUTOFF_NOON, cutoffDayWorld, type CutoffDayWorld } from "./support/cutoff-day-world.js";

async function bought(cycle = PurchaseCycle.NEXT, totalInstallments = 6, start = CUTOFF_NOON) {
    const world = cutoffDayWorld(start);
    const owner = await world.user();
    const card = await world.card(owner, { cycle });
    const purchase = await world.buy(owner, card.id, { totalInstallments });
    return { world, owner, card, purchase };
}

const charged = async (world: CutoffDayWorld, accountId: string) =>
    (await world.charges(accountId))
        .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0))
        .map((movement) => [movement.installmentNumber, movement.date.toISOString()]);

void test("R3 R15: el alta carga la primera mensualidad a mediodia de hoy, mueve reserva a saldo y registra ambos eventos", async () => {
    const { world, card, purchase } = await bought();
    assert.deepEqual([purchase.paidInstallments, purchase.nextChargeDate], [1, { year: 2027, month: 1, day: 18 }]);
    const state = await world.state(card.id, purchase.id);
    assert.deepEqual([state.balance, state.reserved, state.movements], [1_000, 5_000, 1]);
    const [movement] = await world.charges(card.id);
    assert.equal(movement.description, "Cargo de mensualidad 1/6: Laptop");
    assert.equal(movement.date.toISOString(), "2026-12-18T18:00:00.000Z");
    assert.equal(movement.billedAtCutOff, false);
    assert.deepEqual(
        (await world.events()).map((row) => row.event.type),
        [DomainEventType.INSTALLMENT_PURCHASE_CREATED, DomainEventType.INSTALLMENT_PURCHASE_CHARGED],
    );
});

void test("R3: con CLOSING el alta del dia del corte entra al ciclo que cierra y la segunda se carga el 19", async () => {
    const { world, card, purchase } = await bought(PurchaseCycle.CLOSING);
    assert.equal(civilToIso(purchase.nextChargeDate ?? { year: 1, month: 1, day: 1 }), "2026-12-19");
    assert.deepEqual(await world.charge(purchase.id, 2, CUTOFF_NOON), { charged: 0 });
    assert.deepEqual(await world.charge(purchase.id, 2, "2026-12-19T18:00:00Z"), { charged: 1 });
    assert.equal((await world.charges(card.id)).length, 2);
});

void test("R4: una compra de una mensualidad nace liquidada", async () => {
    const { world, card, purchase } = await bought(PurchaseCycle.NEXT, 1);
    assert.deepEqual([purchase.status, purchase.paidInstallments, purchase.nextChargeDate], ["SETTLED", 1, null]);
    const state = await world.state(card.id, purchase.id);
    assert.deepEqual([state.balance, state.reserved], [1_000, 0]);
});

void test("R6 R7: tras varios ciclos apagado el barrido carga todo en orden con su fecha y no duplica", async () => {
    const { world, card, purchase } = await bought();
    const later = "2027-03-20T18:00:00Z";
    assert.equal((await world.sweep(later)).enqueued, 1);
    assert.deepEqual(await world.charge(purchase.id, 2, later), { charged: 3 });
    assert.deepEqual(await charged(world, card.id), [
        [1, "2026-12-18T18:00:00.000Z"],
        [2, "2027-01-18T18:00:00.000Z"],
        [3, "2027-02-18T18:00:00.000Z"],
        [4, "2027-03-18T18:00:00.000Z"],
    ]);
    assert.deepEqual(await world.charge(purchase.id, 2, later), { charged: 0 });
    assert.equal((await world.sweep(later)).found, 0);
    const state = await world.state(card.id, purchase.id);
    assert.deepEqual([state.paid, state.balance, state.reserved], [4, 4_000, 2_000]);
});

void test("R16: pagar una compra activa es conflicto de ciclo y no escribe nada en ningun momento del ciclo", async () => {
    const { world, card, purchase } = await bought();
    for (const iso of [CUTOFF_NOON, "2027-01-17T18:00:00Z", "2027-01-18T18:00:00Z"]) {
        world.at(iso);
        const before = await world.state(card.id, purchase.id);
        await assert.rejects(world.pay(purchase.id), (error) => {
            assert.ok(error instanceof InstallmentCycleChargedError);
            assert.equal(error.reason, "CYCLE_CHARGED");
            return true;
        });
        assert.deepEqual(await world.state(card.id, purchase.id), before, iso);
    }
});

void test("R16: pagar una compra liquidada es conflicto de compra no activa", async () => {
    const { world, purchase } = await bought(PurchaseCycle.NEXT, 1);
    await assert.rejects(world.pay(purchase.id), InvalidInstallmentPurchaseError);
});

void test("R11: el adelanto tras el alta no toca la mensualidad cargada ni el calendario", async () => {
    const { world, owner, card, purchase } = await bought();
    await world.advance(owner, purchase.id, 2);
    const state = await world.state(card.id, purchase.id);
    assert.deepEqual([state.paid, state.advanced, state.next], [1, 2, { year: 2027, month: 1, day: 18 }]);
    await assert.rejects(world.advance(owner, purchase.id, 4), InvalidInstallmentPurchaseError);
});
