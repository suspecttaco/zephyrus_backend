import { test } from "node:test";
import assert from "node:assert/strict";
import { Loan } from "../src/domain/entities/loan.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineLoanRepositoryContract } from "./contracts/loan-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineLoanRepositoryContract("memory", memoryBackend);

void test("R11: el rollback de la unidad de trabajo restaura el prestamo y descarta el alta", async () => {
    const { repos } = await memoryBackend();
    const loan = Loan.create({
        id: crypto.randomUUID(),
        groupId: DEMO_GROUP_ID,
        lenderId: DEMO_USER_ID,
        borrowerId: OTHER_USER_ID,
        loanedAmountInCents: 1000,
        description: "d",
    });
    await repos.loanRepository.save(loan);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                const inside = await repos.loanRepository.findById(loan.id);
                inside?.settle();
                if (inside) await repos.loanRepository.save(inside);
                await repos.loanRepository.save(
                    Loan.create({
                        id: crypto.randomUUID(),
                        groupId: DEMO_GROUP_ID,
                        lenderId: DEMO_USER_ID,
                        borrowerId: OTHER_USER_ID,
                        loanedAmountInCents: 5,
                        description: "otro",
                    }),
                );
                throw new Error("falla");
            }),
        /falla/,
    );
    const found = await repos.loanRepository.findByGroup(DEMO_GROUP_ID);
    assert.equal(found.length, 1);
    assert.equal(found[0].remainingBalance.amountInCents, 1000);
});
