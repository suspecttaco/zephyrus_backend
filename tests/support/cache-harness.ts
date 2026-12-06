import { randomUUID } from "node:crypto";
import { Expense } from "../../src/domain/entities/expense.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import { loadCacheConfig, type CacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer, type CacheLayer } from "../../src/infrastructure/cache/index.js";
import { createMemoryRepositories } from "../helpers.js";
import { counting, type Counted } from "./counting-repositories.js";
import { FakeRedisCache } from "./fake-redis-cache.js";
import { testFolio } from "./folio.js";

export interface CacheHarness {
    repos: ReturnType<typeof createMemoryRepositories>;
    layer: CacheLayer;
    redis: FakeRedisCache | undefined;
    warnings: string[];
    expenses: Counted<IExpenseRepository>;
    settlements: Counted<ISettlementRepository>;
    categories: Counted<IExpenseCategoryRepository>;
    unitOfWork: UnitOfWork;
    clock: { now: number };
}

export interface HarnessOptions {
    redis?: boolean;
    env?: Record<string, string>;
    config?: Partial<CacheConfig>;
}

export function buildHarness(options: HarnessOptions = {}): CacheHarness {
    const repos = createMemoryRepositories();
    const expenses = counting<IExpenseRepository>(repos.expenseRepository);
    const settlements = counting<ISettlementRepository>(repos.settlementRepository);
    const categories = counting<IExpenseCategoryRepository>(repos.expenseCategoryRepository);
    const redis = options.redis ? new FakeRedisCache() : undefined;
    const clock = { now: 0 };
    const warnings: string[] = [];
    const layer = createCacheLayer({
        persistence: {
            expenseRepository: expenses.repo,
            settlementRepository: settlements.repo,
            expenseCategoryRepository: categories.repo,
            expenseParticipationRepository: repos.expenseParticipationRepository,
            budgetRepository: repos.budgetRepository,
            crossBalanceRepository: repos.crossBalanceRepository,
            groupMembershipRepository: repos.groupMembershipRepository,
            loanRepository: repos.loanRepository,
            householdDebtRepository: repos.householdDebtRepository,
            unitOfWork: repos.unitOfWork,
        },
        config: { ...loadCacheConfig(options.env ?? {}), ...options.config },
        redis,
        clock: () => (redis ? redis.now : clock.now),
        warn: (message) => warnings.push(message),
    });
    return { repos, layer, redis, warnings, expenses, settlements, categories, unitOfWork: layer.unitOfWork, clock };
}

export function newExpense(groupId: string, description = "Compra", amountInCents = 1000): Expense {
    return Expense.create({
        id: randomUUID(),
        groupId,
        folio: testFolio(),
        paidBy: randomUUID(),
        categoryId: randomUUID(),
        description,
        amountInCents,
    });
}

export function newSettlement(groupId: string, amountInCents = 500): SettlementPayment {
    return SettlementPayment.create({
        id: randomUUID(),
        groupId,
        fromUserId: randomUUID(),
        toUserId: randomUUID(),
        amountInCents,
    });
}

export const PAGE = { page: 1, limit: 50 } as const;
