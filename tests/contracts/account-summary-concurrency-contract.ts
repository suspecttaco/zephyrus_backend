import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { GetAccountSummary } from "../../src/application/use-cases/get-account-summary.js";
import type { AccountSummary } from "../../src/application/use-cases/get-account-summary.js";
import { OWNER_ID, ctx } from "../support/installment-world.js";
import type { InstallmentWorld } from "../support/installment-world.js";
import type { InstallmentConcurrencyBackend } from "./installment-purchase-concurrency-contract.js";

const NUMERIC_FIELDS = [
    "balanceInCents",
    "installmentDebtInCents",
    "totalDebtInCents",
    "nextInstallmentsTotalInCents",
] as const;

function assertValid(summary: AccountSummary, limit: number): void {
    for (const field of NUMERIC_FIELDS) {
        assert.ok(Number.isSafeInteger(summary[field]), field);
        assert.ok(summary[field] >= 0, field);
    }
    // Dos lecturas sin bloqueo: el disponible puede reflejar un cargo que la lista de compras aun no ve (y al reves).
    const reconstructed = limit - summary.balanceInCents - summary.installmentDebtInCents;
    assert.ok(
        Math.abs((summary.availableCreditInCents ?? Number.NaN) - reconstructed) <= 10_000,
        `disponible ${String(summary.availableCreditInCents)} vs ${String(reconstructed)}`,
    );
    assert.equal(
        summary.installmentDebtInCents,
        summary.pendingInstallments.reduce((sum, row) => sum + row.remainingDebtInCents, 0),
    );
}

// Los resumenes intermedios pueden ver el estado previo o el posterior a una escritura, pero siempre uno valido.
export function defineAccountSummaryConcurrencyScenarios(
    label: string,
    start: () => Promise<InstallmentConcurrencyBackend>,
): void {
    void describe(`account summary concurrency: ${label}`, () => {
        async function withWorld(
            body: (world: InstallmentWorld, read: (accountId: string) => Promise<AccountSummary>) => Promise<void>,
        ): Promise<void> {
            const backend = await start();
            try {
                const useCase = new GetAccountSummary(
                    backend.world.repos.accountRepository,
                    backend.world.repos.installmentPurchaseRepository,
                    backend.world.repos.personalDebtRepository,
                    backend.world.now,
                );
                await body(backend.world, (accountId) => useCase.execute({ accountId, context: ctx(OWNER_ID) }));
            } finally {
                await backend.dispose();
            }
        }

        void test("R8: pagos y adelantos simultaneos con resumenes dejan resumenes validos y la deuda total final exacta", () =>
            withWorld(async (world, read) => {
                const card = await world.account(OWNER_ID, undefined, 1_000_000);
                const a = await world.seedPurchase(card.id, {
                    due: true,
                    totalInstallments: 6,
                    monthlyPaymentInCents: 1_000,
                });
                const b = await world.seedPurchase(card.id, {
                    due: true,
                    totalInstallments: 5,
                    monthlyPaymentInCents: 2_000,
                });
                const writes = [
                    ...Array.from({ length: 4 }, () => world.chargeDue(a.id)),
                    world.advance(ctx(OWNER_ID), b.id, 2),
                    world.chargeDue(b.id),
                ];
                const reads = Array.from({ length: 12 }, () => read(card.id));
                const [seen] = await Promise.all([Promise.all(reads), Promise.allSettled(writes)]);
                for (const summary of seen) assertValid(summary, 1_000_000);

                const final = await read(card.id);
                assertValid(final, 1_000_000);
                assert.equal(final.totalDebtInCents, 16_000);
                assert.equal(final.balanceInCents, 1_000 + 4_000 + 2_000);
                assert.equal(final.installmentDebtInCents, 9_000);
                assert.equal(final.availableCreditInCents, 1_000_000 - 16_000);
                assert.deepEqual(
                    new Map(final.pendingInstallments.map((row) => [row.purchaseId, row.remainingInstallments])),
                    new Map([
                        [a.id, 5],
                        [b.id, 2],
                    ]),
                );
            }));

        void test("R8: cancelar mientras se paga y se lee deja la tarjeta sin deuda de esa compra", () =>
            withWorld(async (world, read) => {
                const card = await world.account(OWNER_ID, undefined, 1_000_000);
                const purchase = await world.seedPurchase(card.id, {
                    due: true,
                    totalInstallments: 6,
                    monthlyPaymentInCents: 1_000,
                });
                const writes = Promise.allSettled([
                    world.chargeDue(purchase.id),
                    world.chargeDue(purchase.id),
                    world.cancel(ctx(OWNER_ID), purchase.id),
                ]);
                const reads = Promise.all(Array.from({ length: 8 }, () => read(card.id)));
                const [, seen] = await Promise.all([writes, reads]);
                for (const summary of seen) assertValid(summary, 1_000_000);
                const final = await read(card.id);
                assert.deepEqual(
                    [final.balanceInCents, final.installmentDebtInCents, final.totalDebtInCents],
                    [0, 0, 0],
                );
                assert.deepEqual(final.pendingInstallments, []);
            }));
    });
}
