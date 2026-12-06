import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    BusinessConflictError,
    InvalidInstallmentPurchaseError,
    UnprocessableEntityError,
} from "../../src/domain/errors.js";
import { OWNER_ID, ctx } from "../support/installment-world.js";
import type { InstallmentWorld } from "../support/installment-world.js";

export interface InstallmentConcurrencyBackend {
    world: InstallmentWorld;
    dispose(): Promise<void>;
}

const fulfilled = <T>(results: PromiseSettledResult<T>[]): T[] =>
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));

const rejected = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : []));

// Los escenarios solo afirman invariantes que no dependen del orden de llegada.
export function defineInstallmentConcurrencyScenarios(
    label: string,
    start: () => Promise<InstallmentConcurrencyBackend>,
): void {
    void describe(`installment purchase concurrency: ${label}`, () => {
        async function withWorld(body: (world: InstallmentWorld) => Promise<void>): Promise<void> {
            const backend = await start();
            try {
                await body(backend.world);
            } finally {
                await backend.dispose();
            }
        }

        const generated = async (world: InstallmentWorld, accountId: string, purchaseId: string): Promise<number> =>
            (await world.repos.movementRepository.findByAccount(accountId)).filter(
                (movement) => movement.installmentPurchaseId === purchaseId,
            ).length;

        void test("R10: N pagos simultaneos de una compra cargan una sola mensualidad y rechazan el resto por ciclo ya cargado", () =>
            withWorld(async (world) => {
                const card = await world.account(OWNER_ID);
                const purchase = await world.seedPurchase(card.id, { totalInstallments: 6 });
                const results = await Promise.allSettled(
                    Array.from({ length: 6 }, () => world.pay(ctx(OWNER_ID), purchase.id)),
                );
                assert.equal(fulfilled(results).length, 1);
                const errors = rejected(results);
                assert.equal(errors.length, 5);
                assert.ok(errors.every((error) => error instanceof BusinessConflictError));
                const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
                assert.ok(stored);
                assert.equal(stored.paidInstallments, 1);
                assert.equal(stored.isActive, true);
                assert.equal(await generated(world, card.id, purchase.id), 1);
                const account = await world.repos.accountRepository.findById(card.id);
                assert.deepEqual(
                    [account?.currentBalance.amountInCents, account?.installmentReserved.amountInCents],
                    [1_000, 5_000],
                );
            }));

        void test("R10: pagos en ciclos sucesivos con el reloj avanzado cargan una mensualidad por ciclo hasta liquidar", () =>
            withWorld(async (world) => {
                const card = await world.account(OWNER_ID);
                const purchase = await world.seedPurchase(card.id, { totalInstallments: 3 });
                for (let cycle = 0; cycle < 3; cycle += 1) {
                    const due = (await world.repos.installmentPurchaseRepository.findById(purchase.id))?.nextChargeDate;
                    assert.ok(due);
                    world.setNow(new Date(Date.UTC(due.year, due.month - 1, due.day - 1, 18)));
                    const results = await Promise.allSettled(
                        Array.from({ length: 4 }, () => world.pay(ctx(OWNER_ID), purchase.id)),
                    );
                    assert.equal(fulfilled(results).length, 1, `ciclo ${String(cycle)}`);
                    assert.ok(
                        rejected(results).every(
                            (error) =>
                                error instanceof BusinessConflictError ||
                                error instanceof InvalidInstallmentPurchaseError,
                        ),
                    );
                }
                const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
                assert.equal(stored?.paidInstallments, 3);
                assert.equal(stored.isActive, false);
                assert.equal(await generated(world, card.id, purchase.id), 3);
                assert.equal(
                    (await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents,
                    0,
                );
            }));

        void test("R10: pagos y adelantos mezclados nunca superan las mensualidades y suman el cargo exacto", () =>
            withWorld(async (world) => {
                const card = await world.account(OWNER_ID);
                const purchase = await world.seedPurchase(card.id, { totalInstallments: 6 });
                const results = await Promise.allSettled([
                    world.pay(ctx(OWNER_ID), purchase.id),
                    world.pay(ctx(OWNER_ID), purchase.id),
                    world.advance(ctx(OWNER_ID), purchase.id, 3),
                    world.advance(ctx(OWNER_ID), purchase.id, 3),
                    world.advance(ctx(OWNER_ID), purchase.id, 2),
                ]);
                const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
                assert.ok(stored);
                assert.ok(stored.remainingInstallments >= 0);
                const charged = fulfilled(results).reduce(
                    (sum, result) => sum + result.movement.amount.amountInCents,
                    0,
                );
                assert.equal(charged, (stored.paidInstallments + stored.advancedInstallments) * 1_000);
                assert.equal(
                    (await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents,
                    charged,
                );
                assert.ok(
                    rejected(results).every(
                        (error) =>
                            error instanceof InvalidInstallmentPurchaseError || error instanceof BusinessConflictError,
                    ),
                );
                assert.equal(
                    (await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents,
                    stored.remainingDebt.amountInCents,
                );
            }));

        void test("R10: dos pagos con credito de sobra dan un aceptado y un rechazo y el disponible no cambia al cargar", () =>
            withWorld(async (world) => {
                const card = await world.account(OWNER_ID, undefined, 100_000);
                const purchase = await world.seedPurchase(card.id, { monthlyPaymentInCents: 10_000 });
                const availableBefore = (await world.repos.accountRepository.findById(card.id))?.availableCredit;
                const results = await Promise.allSettled([
                    world.pay(ctx(OWNER_ID), purchase.id),
                    world.pay(ctx(OWNER_ID), purchase.id),
                ]);
                assert.equal(fulfilled(results).length, 1);
                assert.equal(rejected(results).length, 1);
                assert.equal(
                    (await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents,
                    10_000,
                );
                assert.equal(await generated(world, card.id, purchase.id), 1);
                assert.deepEqual(
                    (await world.repos.accountRepository.findById(card.id))?.availableCredit,
                    availableBefore,
                );
            }));

        void test("R10: pagar y cancelar a la vez dejan la tarjeta sin deuda ni reserva y con el reembolso de lo cargado", () =>
            withWorld(async (world) => {
                const card = await world.account(OWNER_ID);
                const purchase = await world.seedPurchase(card.id);
                const results = await Promise.allSettled([
                    world.pay(ctx(OWNER_ID), purchase.id),
                    world.cancel(ctx(OWNER_ID), purchase.id),
                ]);
                assert.equal(fulfilled<unknown>(results).length >= 1, true);
                assert.ok(
                    rejected(results).every(
                        (error) =>
                            error instanceof InvalidInstallmentPurchaseError || error instanceof BusinessConflictError,
                    ),
                );
                const account = await world.repos.accountRepository.findById(card.id);
                assert.deepEqual(
                    [account?.currentBalance.amountInCents, account?.installmentReserved.amountInCents],
                    [0, 0],
                );
                assert.equal((await world.repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, false);
                const paid = results[0].status === "fulfilled";
                assert.equal(await generated(world, card.id, purchase.id), paid ? 2 : 0);
            }));

        void test("R4: alta y borrado de la misma tarjeta a la vez: gana el borrado (422) o gana el alta (409), nunca otra cosa", () =>
            withWorld(async (world) => {
                for (let round = 0; round < 5; round += 1) {
                    const card = await world.account(OWNER_ID);
                    const [created, removed] = await Promise.allSettled([
                        world.create(ctx(OWNER_ID), card.id),
                        world.deleteAccount(ctx(OWNER_ID), card.id),
                    ]);
                    const purchases = await world.repos.installmentPurchaseRepository.findByAccount(card.id);
                    if (created.status === "fulfilled") {
                        assert.equal(removed.status, "rejected");
                        assert.ok(removed.reason instanceof BusinessConflictError);
                        assert.equal(purchases.length, 1);
                        assert.ok(await world.repos.accountRepository.findById(card.id));
                    } else {
                        assert.ok(created.reason instanceof UnprocessableEntityError);
                        assert.equal(removed.status, "fulfilled");
                        assert.equal(purchases.length, 0);
                        assert.equal(await world.repos.accountRepository.findById(card.id), null);
                    }
                }
            }));
    });
}
