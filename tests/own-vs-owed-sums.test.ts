import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetAccountSummary } from "../src/application/use-cases/get-account-summary.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { contextOf } from "./support/dashboard-use-case.js";
import { CYCLE_NOW, seedDebt } from "./support/own-vs-owed-world.js";
import { seedDebit } from "./support/statement-cycle-world.js";

void test("R12: una suma de deudas fuera del rango seguro lanza el error controlado en vez de un numero invalido", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const userId = randomUUID();
    const debit = await seedDebit(repos, userId);
    const huge = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    await seedDebt(repos, { creditorUserId: userId, accountId: debit.id, amountInCents: huge, cashLoan: true });
    await seedDebt(repos, { creditorUserId: userId, accountId: debit.id, amountInCents: huge, cashLoan: true });
    const useCase = new GetAccountSummary(
        repos.accountRepository,
        repos.installmentPurchaseRepository,
        repos.personalDebtRepository,
        () => CYCLE_NOW,
    );
    await assert.rejects(useCase.execute({ accountId: debit.id, context: contextOf(userId) }), DomainValidationError);
});

void test("R12: cada cifra nueva del resumen es un entero no negativo (o null)", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const userId = randomUUID();
    const debit = await seedDebit(repos, userId);
    await seedDebt(repos, { creditorUserId: userId, accountId: debit.id, amountInCents: 1, cashLoan: true });
    const useCase = new GetAccountSummary(
        repos.accountRepository,
        repos.installmentPurchaseRepository,
        repos.personalDebtRepository,
        () => CYCLE_NOW,
    );
    const result = await useCase.execute({ accountId: debit.id, context: contextOf(userId) });
    assert.ok(Number.isSafeInteger(result.owedToMeInCents) && result.owedToMeInCents >= 0);
    assert.equal(result.ownShareInCents, null);
});
