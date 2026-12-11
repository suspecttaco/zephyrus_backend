import { test } from "node:test";
import assert from "node:assert/strict";
import { RecurringPayment } from "../src/domain/entities/recurring-payment.js";
import { MovementCategory, RecurringFrequency } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineRecurringPaymentRepositoryContract } from "./contracts/recurring-payment-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineRecurringPaymentRepositoryContract("memory", memoryBackend);

void test("R15: el rollback de la unidad de trabajo descarta el alta y restaura la edicion", async () => {
    const { repos } = await memoryBackend();
    const base = {
        userId: DEMO_USER_ID,
        amountInCents: 100,
        frequency: RecurringFrequency.MONTHLY,
        payDay: 5,
        payMonth: null,
        startDate: { year: 2026, month: 12, day: 1 },
        accountId: crypto.randomUUID(),
        category: MovementCategory.UTILITIES,
        processingDays: 0,
    };
    const payment = RecurringPayment.create({ ...base, id: crypto.randomUUID(), name: "Agua" });
    await repos.recurringPaymentRepository.save(payment);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.recurringPaymentRepository.save(payment.update({ ...base, name: "Agua 2" }));
                await repos.recurringPaymentRepository.save(
                    RecurringPayment.create({ ...base, id: crypto.randomUUID(), name: "Otro" }),
                );
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal(await repos.recurringPaymentRepository.countByUser(DEMO_USER_ID), 1);
    assert.equal((await repos.recurringPaymentRepository.findById(payment.id))?.name, "Agua");
});
