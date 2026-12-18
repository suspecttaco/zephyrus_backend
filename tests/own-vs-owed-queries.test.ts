import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetAccountSummary } from "../src/application/use-cases/get-account-summary.js";
import { GetStatementCycleView } from "../src/application/use-cases/get-statement-cycle-view.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { counting } from "./support/counting-repositories.js";
import { contextOf, dashboardUseCase } from "./support/dashboard-use-case.js";
import { CYCLE_NOW, seedDebt } from "./support/own-vs-owed-world.js";
import { seedCard, seedDebit, seedMovement } from "./support/statement-cycle-world.js";

interface Size {
    accounts: number;
    debts: number;
    charges: number;
}

type Calls = Record<string, number>;

const flatten = (calls: Record<string, Calls>): Calls =>
    Object.fromEntries(
        Object.entries(calls).flatMap(([repo, methods]) =>
            Object.entries(methods).map(([method, count]) => [`${repo}.${method}`, count]),
        ),
    );

async function populate(size: Size) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const userId = randomUUID();
    const card = await seedCard(repos, userId);
    for (let index = 1; index < size.accounts; index += 1) await seedDebit(repos, userId, `Cuenta ${String(index)}`);
    const movements = [];
    for (let index = 0; index < size.charges; index += 1) {
        movements.push(await seedMovement(repos, { accountId: card.id, date: "2026-12-01T18:00:00.000Z" }));
    }
    for (let index = 0; index < size.debts; index += 1) {
        await seedDebt(repos, {
            creditorUserId: userId,
            accountId: card.id,
            amountInCents: 1_000,
            movementId: movements.length > 0 ? movements[index % movements.length].id : undefined,
        });
    }
    return { repos, userId, card };
}

async function summaryCalls(size: Size): Promise<Calls> {
    const { repos, userId, card } = await populate(size);
    const accounts = counting(repos.accountRepository);
    const purchases = counting(repos.installmentPurchaseRepository);
    const debts = counting(repos.personalDebtRepository);
    const useCase = new GetAccountSummary(accounts.repo, purchases.repo, debts.repo, () => CYCLE_NOW);
    await useCase.execute({ accountId: card.id, context: contextOf(userId) });
    return flatten({ accounts: accounts.calls, purchases: purchases.calls, debts: debts.calls });
}

async function cycleCalls(size: Size): Promise<Calls> {
    const { repos, userId, card } = await populate(size);
    const accounts = counting(repos.accountRepository);
    const movements = counting(repos.movementRepository);
    const purchases = counting(repos.installmentPurchaseRepository);
    const payments = counting(repos.recurringPaymentRepository);
    const debts = counting(repos.personalDebtRepository);
    const useCase = new GetStatementCycleView(
        accounts.repo,
        movements.repo,
        purchases.repo,
        payments.repo,
        debts.repo,
        () => CYCLE_NOW,
    );
    await useCase.execute({ context: contextOf(userId), accountId: card.id, page: 1, limit: 50 });
    return flatten({
        accounts: accounts.calls,
        movements: movements.calls,
        purchases: purchases.calls,
        payments: payments.calls,
        debts: debts.calls,
    });
}

async function boardCalls(size: Size): Promise<Calls> {
    const { repos, userId } = await populate(size);
    const { useCase, calls } = dashboardUseCase(repos, CYCLE_NOW);
    await useCase.execute({ context: contextOf(userId), recentLimit: 10, upcomingDays: 30 });
    return flatten(calls);
}

const SMALL: Size = { accounts: 1, debts: 5, charges: 1 };
const LARGE: Size = { accounts: 30, debts: 500, charges: 200 };

void test("R11: el resumen lee las deudas una vez y las lecturas son constantes", async () => {
    const small = await summaryCalls(SMALL);
    const large = await summaryCalls(LARGE);
    assert.deepEqual(large, small);
    assert.equal(small["debts.findActiveByCreditor"], 1);
    assert.deepEqual(
        Object.keys(small).filter((key) => key.startsWith("debts.")),
        ["debts.findActiveByCreditor"],
    );
});

void test("R11: los ciclos leen las deudas una vez, sin consulta por cargo, mensualidad ni deuda", async () => {
    const small = await cycleCalls(SMALL);
    const large = await cycleCalls(LARGE);
    assert.deepEqual(large, small);
    assert.equal(small["debts.findActiveByCreditor"], 1);
    assert.deepEqual(
        Object.keys(small).filter((key) => key.startsWith("debts.")),
        ["debts.findActiveByCreditor"],
    );
});

void test("R11: el tablero suma una sola lectura de deudas a la de GetDebtSummary y sigue constante", async () => {
    // GetDebtSummary ya resuelve cada contacto con su propia lectura; N79 no la toca y no suma ninguna.
    const withoutContacts = ({ "contactRepository.findById": _contacts, ...rest }: Calls): Calls => rest;
    const small = await boardCalls(SMALL);
    const large = await boardCalls(LARGE);
    assert.deepEqual(withoutContacts(large), withoutContacts(small));
    assert.equal(small["personalDebtRepository.findActiveByCreditor"], 2);
    const debtReads = Object.keys(small).filter((key) => key.startsWith("personalDebtRepository."));
    assert.deepEqual(debtReads.sort(), ["personalDebtRepository.findActiveByCreditor"]);
});
