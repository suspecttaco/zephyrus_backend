import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { OWNER_ID, ctx, installmentWorld } from "./support/installment-world.js";

const at = (iso: string): Date => new Date(iso);

async function chargesOf(world: Awaited<ReturnType<typeof installmentWorld>>, accountId: string) {
    return (await world.repos.movementRepository.findByAccount(accountId)).filter(
        (movement) => movement.installmentNumber !== null,
    );
}

void test("R6: ocho ejecuciones simultaneas del mismo job cargan la mensualidad una sola vez", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id);
    const now = at("2026-12-15T20:00:00Z");
    const results = await Promise.all(Array.from({ length: 8 }, () => world.charge(purchase.id, 1, now)));
    assert.equal(
        results.reduce((sum, result) => sum + result.charged, 0),
        1,
    );
    assert.equal((await chargesOf(world, card.id)).length, 1);
    const account = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual(
        [account?.currentBalance.amountInCents, account?.installmentReserved.amountInCents],
        [1_000, 5_000],
    );
    const events = (await world.events()).filter(
        (row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
    );
    assert.equal(events.length, 1);
});

void test("R6, R11: cargo automatico y pagar manual del mismo ciclo cargan una sola mensualidad", async () => {
    for (let round = 0; round < 5; round += 1) {
        const world = await installmentWorld();
        const card = await world.account(OWNER_ID);
        const purchase = await world.create(ctx(OWNER_ID), card.id);
        world.setNow(at("2026-12-15T20:00:00Z"));
        const settled = await Promise.allSettled([
            world.charge(purchase.id, 1, world.now()),
            world.pay(ctx(OWNER_ID), purchase.id),
        ]);
        const charged = (await chargesOf(world, card.id)).map((movement) => movement.installmentNumber);
        assert.equal(new Set(charged).size, charged.length, `ronda ${String(round)}: ${charged.join(",")}`);
        assert.ok(settled.every((result) => result.status === "fulfilled" || result.reason instanceof Error));
        const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
        const account = await world.repos.accountRepository.findById(card.id);
        assert.ok(account);
        assert.equal(account.installmentReserved.amountInCents, stored?.remainingDebt.amountInCents);
        assert.equal(account.currentBalance.amountInCents, charged.length * 1_000);
    }
});

void test("R6, R9: cargo y cancelacion a la vez dejan reserva cero y un reembolso igual a lo cargado", async () => {
    for (let round = 0; round < 5; round += 1) {
        const world = await installmentWorld();
        const card = await world.account(OWNER_ID);
        const purchase = await world.create(ctx(OWNER_ID), card.id);
        await Promise.allSettled([
            world.charge(purchase.id, 1, at("2026-12-15T20:00:00Z")),
            world.cancel(ctx(OWNER_ID), purchase.id),
        ]);
        const account = await world.repos.accountRepository.findById(card.id);
        assert.deepEqual(
            [account?.currentBalance.amountInCents, account?.installmentReserved.amountInCents],
            [0, 0],
            `ronda ${String(round)}`,
        );
        assert.equal((await world.repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, false);
    }
});

void test("R6, R3: cargo, adelanto, pagar y gasto manual a la vez conservan reserva = deuda restante y numeros unicos", async () => {
    for (let round = 0; round < 5; round += 1) {
        const world = await installmentWorld();
        const card = await world.account(OWNER_ID);
        const purchase = await world.create(ctx(OWNER_ID), card.id, {
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
        });
        world.setNow(at("2026-12-15T20:00:00Z"));
        await Promise.allSettled([
            world.charge(purchase.id, 1, world.now()),
            world.pay(ctx(OWNER_ID), purchase.id),
            world.advance(ctx(OWNER_ID), purchase.id, 1),
            world.advance(ctx(OWNER_ID), purchase.id, 2),
        ]);
        const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
        assert.ok(stored);
        const numbers = (await chargesOf(world, card.id)).map((movement) => movement.installmentNumber);
        assert.equal(new Set(numbers).size, numbers.length);
        const account = await world.repos.accountRepository.findById(card.id);
        assert.ok(account);
        assert.equal(account.installmentReserved.amountInCents, stored.remainingDebt.amountInCents);
        assert.equal(
            account.currentBalance.amountInCents,
            (stored.paidInstallments + stored.advancedInstallments) * 1_000,
        );
    }
});

void test("R3: altas simultaneas con credito para una sola aceptan exactamente una", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID, undefined, 100_000);
    const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
            world.create(ctx(OWNER_ID), card.id, {
                totalAmountInCents: 60_000,
                totalInstallments: 6,
                monthlyPaymentInCents: 10_000,
            }),
        ),
    );
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents, 60_000);
});
