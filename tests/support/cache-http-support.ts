import type { PoolStats } from "../../src/application/persistence-metrics.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import type { ICrossBalanceRepository } from "../../src/domain/repositories/cross-balance-repository.js";
import type { ILoanRepository } from "../../src/domain/repositories/loan-repository.js";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import { loadCacheConfig, type CacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer, type CacheLayer } from "../../src/infrastructure/cache/index.js";
import type { AppDependencies } from "../../src/presentation/app.js";
import { startEntitiesApp, type EntitiesApp } from "./entities-support.js";
import { counting, type Counted } from "./counting-repositories.js";
import { FakeRedisCache } from "./fake-redis-cache.js";

export interface CachedApp extends EntitiesApp {
    layer: CacheLayer;
    redis: FakeRedisCache | undefined;
    expenses: Counted<IExpenseRepository>;
    settlements: Counted<ISettlementRepository>;
    categories: Counted<IExpenseCategoryRepository>;
    crossBalances: Counted<ICrossBalanceRepository>;
    loans: Counted<ILoanRepository>;
}

export interface CachedAppOptions {
    redis?: boolean;
    config?: Partial<CacheConfig>;
    env?: Record<string, string>;
    withOutcomes?: boolean;
    connection?: Pick<RedisConnection, "eval" | "state">;
    metricsToken?: string;
    requestLogging?: boolean;
    pool?: PoolStats | null;
    overrides?: Partial<AppDependencies>;
}

export async function startCachedApp(options: CachedAppOptions = {}): Promise<CachedApp> {
    let captured: Omit<CachedApp, keyof EntitiesApp> | undefined;
    const app = await startEntitiesApp((repos) => {
        const expenses = counting<IExpenseRepository>(repos.expenseRepository);
        const settlements = counting<ISettlementRepository>(repos.settlementRepository);
        const categories = counting<IExpenseCategoryRepository>(repos.expenseCategoryRepository);
        const crossBalances = counting<ICrossBalanceRepository>(repos.crossBalanceRepository);
        const loans = counting<ILoanRepository>(repos.loanRepository);
        const redis = options.redis ? new FakeRedisCache() : undefined;
        const layer = createCacheLayer({
            persistence: {
                expenseRepository: expenses.repo,
                settlementRepository: settlements.repo,
                expenseCategoryRepository: categories.repo,
                expenseParticipationRepository: repos.expenseParticipationRepository,
                budgetRepository: repos.budgetRepository,
                crossBalanceRepository: crossBalances.repo,
                groupMembershipRepository: repos.groupMembershipRepository,
                loanRepository: loans.repo,
                householdDebtRepository: repos.householdDebtRepository,
                unitOfWork: repos.unitOfWork,
            },
            config: { ...loadCacheConfig(options.env ?? {}), ...options.config },
            redis: options.connection ?? redis,
            warn: () => undefined,
        });
        captured = { layer, redis, expenses, settlements, categories, crossBalances, loans };
        return {
            expenseRepository: layer.repositories.expenseRepository,
            settlementRepository: layer.repositories.settlementRepository,
            expenseCategoryRepository: layer.repositories.expenseCategoryRepository,
            expenseParticipationRepository: layer.repositories.expenseParticipationRepository,
            budgetRepository: layer.repositories.budgetRepository,
            crossBalanceRepository: layer.repositories.crossBalanceRepository,
            groupMembershipRepository: layer.repositories.groupMembershipRepository,
            loanRepository: layer.repositories.loanRepository,
            householdDebtRepository: layer.repositories.householdDebtRepository,
            reportCache: layer.reportCache,
            groupViewCache: layer.groupViewCache,
            unitOfWork: layer.unitOfWork,
            cacheOutcomes: options.withOutcomes ? layer.outcomes : undefined,
            ...options.overrides,
            health: { cache: () => layer.health() },
            ...(options.requestLogging === undefined ? {} : { requestLogging: options.requestLogging }),
            metrics: options.metricsToken
                ? {
                      token: options.metricsToken,
                      read: () => ({
                          cache: {
                              enabled: layer.health() !== "disabled",
                              mode: layer.mode(),
                              health: layer.health(),
                              ...layer.stats(),
                          },
                          pool: options.pool ?? null,
                      }),
                  }
                : undefined,
        };
    });
    if (!captured) throw new Error("cache layer was not created");
    return { ...app, ...captured };
}

export async function withCachedApp(options: CachedAppOptions, run: (app: CachedApp) => Promise<void>): Promise<void> {
    const app = await startCachedApp(options);
    try {
        await run(app);
    } finally {
        await app.close();
    }
}
