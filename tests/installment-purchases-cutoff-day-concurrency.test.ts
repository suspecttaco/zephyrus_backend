import { test } from "node:test";
import assert from "node:assert/strict";
import { InstallmentCycleChargedError } from "../src/domain/errors.js";
import { cutoffDayWorld } from "./support/cutoff-day-world.js";
import type { CutoffDayWorld } from "./support/cutoff-day-world.js";

const EDGES = [
    { name: "compra del 17 con primer cargo hoy", boughtAt: "2026-12-17T18:00:00Z" },
    { name: "compra de hoy con primer cargo el siguiente corte", boughtAt: "2026-12-18T18:00:00Z" },
];
const CUT_OFF_DAY = "2026-12-18T18:00:00Z";

async function settle(world: CutoffDayWorld, attempts: number, boughtAt: string) {
    const owner = await world.user();
    world.at(boughtAt);
    const card = await world.card(owner);
    const purchase = await world.buy(owner, card.id);
    world.at(CUT_OFF_DAY);
    const results = await Promise.allSettled(Array.from({ length: attempts }, () => world.pay(owner, purchase.id)));
    return { card, purchase, results };
}

for (const edge of EDGES) {
    for (const attempts of [2, 8]) {
        void test(`R4: ${String(attempts)} pagar simultaneos (${edge.name}): una 200, el resto 409 de cierre, un movimiento y una mensualidad`, async () => {
            const world = cutoffDayWorld();
            const { card, purchase, results } = await settle(world, attempts, edge.boughtAt);
            const fulfilled = results.filter((result) => result.status === "fulfilled");
            assert.equal(fulfilled.length, 1);
            for (const result of results) {
                if (result.status === "rejected") {
                    assert.ok(result.reason instanceof InstallmentCycleChargedError);
                    assert.equal(result.reason.reason, "CHARGED_FOR_CLOSING_CYCLE");
                }
            }
            const state = await world.state(card.id, purchase.id);
            assert.deepEqual([state.paid, state.movements, state.balance, state.reserved], [1, 1, 1_000, 5_000]);
            assert.equal(state.syncCalls, 1);
            assert.equal((await world.charges(card.id)).length, 1);
        });
    }

    void test(`R4 R6: pagar y ChargeInstallment a la vez (${edge.name}): un solo cargo en cualquier orden`, async () => {
        for (let round = 0; round < 5; round += 1) {
            const world = cutoffDayWorld();
            const owner = await world.user();
            world.at(edge.boughtAt);
            const card = await world.card(owner);
            const purchase = await world.buy(owner, card.id);
            world.at(CUT_OFF_DAY);
            const settled = await Promise.allSettled([
                world.pay(owner, purchase.id),
                world.charge(purchase.id, 1, CUT_OFF_DAY),
                world.pay(owner, purchase.id),
                world.charge(purchase.id, 1, CUT_OFF_DAY),
            ]);
            const numbers = (await world.charges(card.id)).map((movement) => movement.installmentNumber);
            assert.deepEqual(numbers, [1], `ronda ${String(round)}`);
            const state = await world.state(card.id, purchase.id);
            assert.deepEqual([state.paid, state.balance, state.reserved], [1, 1_000, 5_000]);
            assert.ok(settled.every((result) => result.status === "fulfilled" || result.reason instanceof Error));
        }
    });
}
