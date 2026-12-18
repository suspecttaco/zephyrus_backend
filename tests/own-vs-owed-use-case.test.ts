import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetAccountSummary } from "../src/application/use-cases/get-account-summary.js";
import { GetStatementCycleView } from "../src/application/use-cases/get-statement-cycle-view.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { contextOf, dashboardUseCase } from "./support/dashboard-use-case.js";
import { CYCLE_NOW, oweWorld } from "./support/own-vs-owed-world.js";

const WRITES = /^(save|delete|remove|update|insert|create|lock|append|record|publish|apply)/i;

function spied<T extends object>(repo: T, writes: string[]): T {
    return new Proxy(repo, {
        get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof value !== "function" || typeof property !== "string") return value;
            if (WRITES.test(property)) writes.push(property);
            return (value as (...args: unknown[]) => unknown).bind(target);
        },
    });
}

void test("R11: resumen, ciclos y tablero no escriben, bloquean ni emiten eventos", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const userId = randomUUID();
    const world = await oweWorld(repos, userId);
    const writes: string[] = [];
    const wrap = <T extends object>(repo: T): T => spied(repo, writes);
    const context = contextOf(userId);

    const summary = new GetAccountSummary(
        wrap(repos.accountRepository),
        wrap(repos.installmentPurchaseRepository),
        wrap(repos.personalDebtRepository),
        () => CYCLE_NOW,
    );
    const cycle = new GetStatementCycleView(
        wrap(repos.accountRepository),
        wrap(repos.movementRepository),
        wrap(repos.installmentPurchaseRepository),
        wrap(repos.recurringPaymentRepository),
        wrap(repos.personalDebtRepository),
        () => CYCLE_NOW,
    );
    const before = await repos.personalDebtRepository.findActiveByCreditor(userId);
    const resumen = await summary.execute({ accountId: world.card.id, context });
    await cycle.execute({ context, accountId: world.card.id, page: 1, limit: 10 });
    const board = dashboardUseCase(repos, CYCLE_NOW);
    await board.useCase.execute({ context, recentLimit: 10, upcomingDays: 30 });

    assert.deepEqual(writes, []);
    assert.equal(resumen.owedToMeInCents, 220_000);
    const after = await repos.personalDebtRepository.findActiveByCreditor(userId);
    assert.deepEqual(
        after.map((debt) => debt.toProps()),
        before.map((debt) => debt.toProps()),
    );
});
