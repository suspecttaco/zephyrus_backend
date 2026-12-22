import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineInstallmentPurchaseRepositoryContract } from "./contracts/installment-purchase-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType } from "../src/domain/enums.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineInstallmentPurchaseRepositoryContract("memory", memoryBackend);

void test("R15: el rollback de la unidad de trabajo descarta compras guardadas dentro", async () => {
    const { repos } = await memoryBackend();
    const card = Account.create({
        id: crypto.randomUUID(),
        userId: DEMO_USER_ID,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 10,
    });
    await repos.accountRepository.save(card);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.installmentPurchaseRepository.save(
                    InstallmentPurchase.create({
                        id: crypto.randomUUID(),
                        accountId: card.id,
                        description: "x",
                        totalAmountInCents: 300,
                        totalInstallments: 3,
                        monthlyPaymentInCents: 100,
                    }),
                );
                throw new Error("falla");
            }),
        /falla/,
    );
    const page = await repos.installmentPurchaseRepository.search({ accountIds: [card.id], page: 1, limit: 10 });
    assert.equal(page.total, 0);
});
