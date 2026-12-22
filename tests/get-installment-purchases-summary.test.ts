import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetInstallmentPurchasesSummary } from "../src/application/use-cases/installment-purchases/get-installment-purchases-summary.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, UserRole } from "../src/domain/enums.js";
import type { IAccountRepository } from "../src/domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../src/domain/repositories/installment-purchase-repository.js";
import { counting, type Counted } from "./support/counting-repositories.js";
import { GLOBAL_ADMIN_ID, OWNER_ID, STRANGER_ID, ctx, installmentWorld } from "./support/installment-world.js";

async function summaryWorld() {
    const world = await installmentWorld();
    const purchases: Counted<IInstallmentPurchaseRepository> = counting(world.repos.installmentPurchaseRepository);
    const accounts: Counted<IAccountRepository> = counting(world.repos.accountRepository);
    const useCase = new GetInstallmentPurchasesSummary(accounts.repo, purchases.repo, world.now);
    const reads = () => ({ purchases: { ...purchases.calls }, accounts: { ...accounts.calls } });
    async function card(userId: string, name: string, type = AccountType.CREDIT): Promise<Account> {
        const created = Account.create({
            id: randomUUID(),
            userId,
            name,
            type,
            creditLimitInCents: type === AccountType.CREDIT ? 1_000_000 : undefined,
            cutOffDay: type === AccountType.CREDIT ? 15 : undefined,
        });
        await world.repos.accountRepository.save(created);
        return created;
    }
    return { world, useCase, reads, card };
}

void test("N83 R16: con 0 tarjetas no lee compras y responde ceros", async () => {
    const { useCase, reads } = await summaryWorld();
    const summary = await useCase.execute({ context: ctx(OWNER_ID) });
    assert.equal(summary.activePlans, 0);
    assert.equal(summary.totalDebtInCents, 0);
    assert.equal(summary.nextCharge, null);
    assert.equal(summary.month, "2026-12");
    assert.deepEqual(reads(), { purchases: {}, accounts: { findByUser: 1 } });
});

void test("N83 R16: con 1, 3 y 40 tarjetas hace una lectura de cuentas, una de activas y una de conteos", async () => {
    for (const cards of [1, 3, 40]) {
        const { world, useCase, reads, card } = await summaryWorld();
        for (let index = 0; index < cards; index += 1) {
            await world.seedPurchase((await card(OWNER_ID, `Tarjeta ${String(index)}`)).id);
        }
        const summary = await useCase.execute({ context: ctx(OWNER_ID) });
        assert.equal(summary.activePlans, cards);
        assert.equal(summary.activeCards, cards);
        assert.equal(summary.totalDebtInCents, cards * 6_000);
        assert.equal(summary.totalInstallments, cards * 6);
        assert.equal(summary.coveredInstallments, 0);
        assert.deepEqual(
            reads(),
            { purchases: { findActiveByAccounts: 1, countByAccounts: 1 }, accounts: { findByUser: 1 } },
            `${String(cards)} tarjetas`,
        );
    }
});

void test("N83 R11, R12: excluye debito y tarjetas ajenas, cuenta las terminadas en counts y el administrador global solo ve lo propio", async () => {
    const { world, useCase, card } = await summaryWorld();
    const mine = await card(OWNER_ID, "Mia");
    await card(OWNER_ID, "Nomina", AccountType.DEBIT);
    const theirs = await card(STRANGER_ID, "Ajena");
    await world.seedPurchase(mine.id);
    const cancelled = await world.seedPurchase(mine.id);
    await world.seedPurchase(theirs.id);
    await world.cancel(ctx(OWNER_ID), cancelled.id);

    const own = await useCase.execute({ context: ctx(OWNER_ID) });
    assert.equal(own.activePlans, 1);
    assert.equal(own.totalDebtInCents, 6_000);
    assert.deepEqual(own.counts, {
        active: { purchases: 1, cards: 1 },
        finished: { purchases: 1, cards: 1 },
        all: { purchases: 2, cards: 1 },
    });
    assert.equal(own.nextCharge?.accountName, "Mia");
    const admin = await useCase.execute({ context: ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN) });
    assert.equal(admin.activePlans, 0);
    assert.equal(admin.nextCharge, null);
    const stranger = await useCase.execute({ context: ctx(STRANGER_ID) });
    assert.equal(stranger.nextCharge?.accountName, "Ajena");
});
