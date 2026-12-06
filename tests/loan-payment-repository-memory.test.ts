import { test } from "node:test";
import assert from "node:assert/strict";
import { LoanPayment } from "../src/domain/entities/loan-payment.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineLoanPaymentRepositoryContract } from "./contracts/loan-payment-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineLoanPaymentRepositoryContract("memory", memoryBackend);

void test("R24: el rollback de la unidad de trabajo descarta los abonos guardados dentro", async () => {
    const { repos } = await memoryBackend();
    const loanId = crypto.randomUUID();
    const payment = (id: string) =>
        LoanPayment.create({
            id,
            loanId,
            groupId: crypto.randomUUID(),
            amountInCents: 10,
            paidBy: DEMO_USER_ID,
            remainingAfterInCents: 0,
        });
    await repos.loanPaymentRepository.save(payment(crypto.randomUUID()));
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.loanPaymentRepository.save(payment(crypto.randomUUID()));
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal((await repos.loanPaymentRepository.findByLoan(loanId)).length, 1);
});
