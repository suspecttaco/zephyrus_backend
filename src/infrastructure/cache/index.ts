import { RequestCacheOutcomes } from "../../application/cache-outcome.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import type { IExpenseCategoryRepository } from "../../domain/repositories/expense-category-repository.js";
import type { IBudgetRepository } from "../../domain/repositories/budget-repository.js";
import type { ICrossBalanceRepository } from "../../domain/repositories/cross-balance-repository.js";
import type { IExpenseParticipationRepository } from "../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import type { IGroupMembershipRepository } from "../../domain/repositories/group-membership-repository.js";
import { passThroughGroupViewCache } from "../../application/group-view-cache.js";
import type { GroupViewCache } from "../../application/group-view-cache.js";
import type { IHouseholdDebtRepository } from "../../domain/repositories/household-debt-repository.js";
import type { ILoanRepository } from "../../domain/repositories/loan-repository.js";
import { passThroughReportCache } from "../../application/report-cache.js";
import type { ReportCache } from "../../application/report-cache.js";
import type { ISettlementRepository } from "../../domain/repositories/settlement-repository.js";
import type { RedisConnection } from "../connections/redis-connection.js";
import { CacheAwareUnitOfWork } from "./cache-aware-unit-of-work.js";
import type { CacheConfig } from "./cache-config.js";
import { CacheInvalidator } from "./cache-invalidator.js";
import { newCounters, type CacheCounters, type CacheStats } from "./cache-stats.js";
import { CachedExpenseCategoryRepository } from "./cached-expense-category-repository.js";
import { CachedExpenseRepository } from "./cached-expense-repository.js";
import { CachedReader } from "./cached-reader.js";
import { CachedGroupViewStore } from "./cached-group-view-store.js";
import { CachedReportStore } from "./cached-report-store.js";
import {
    InvalidatingBudgetRepository,
    InvalidatingCrossBalanceRepository,
    InvalidatingHouseholdDebtRepository,
    InvalidatingLoanRepository,
    InvalidatingMembershipRepository,
    InvalidatingParticipationRepository,
} from "./invalidating-repositories.js";
import { CachedSettlementRepository } from "./cached-settlement-repository.js";
import { FallbackCacheStore } from "./fallback-cache-store.js";
import { MemoryCacheStore } from "./memory-cache-store.js";
import { RedisCacheStore } from "./redis-cache-store.js";
import { TxScope } from "./tx-scope.js";

export type CacheHealth = "up" | "degraded" | "disabled";

export interface CacheRepositories {
    expenseRepository: IExpenseRepository;
    settlementRepository: ISettlementRepository;
    expenseCategoryRepository: IExpenseCategoryRepository;
    // Estos cinco no se leen con caché: solo invalidan los reportes del hogar al escribir.
    expenseParticipationRepository: IExpenseParticipationRepository;
    budgetRepository: IBudgetRepository;
    crossBalanceRepository: ICrossBalanceRepository;
    groupMembershipRepository: IGroupMembershipRepository;
    loanRepository: ILoanRepository;
    householdDebtRepository: IHouseholdDebtRepository;
}

export interface CacheLayer {
    repositories: CacheRepositories;
    reportCache: ReportCache;
    groupViewCache: GroupViewCache;
    unitOfWork: UnitOfWork;
    outcomes: RequestCacheOutcomes;
    mode(): "redis" | "memory";
    health(): CacheHealth;
    stats(): CacheStats;
}

export interface CacheLayerInput {
    persistence: CacheRepositories & { unitOfWork: UnitOfWork };
    config: CacheConfig;
    redis?: Pick<RedisConnection, "eval" | "state">;
    clock?: () => number;
    warn?: (message: string) => void;
}

function snapshot(counters: CacheCounters, evictions: number): CacheStats {
    return { ...counters, evictions, redis: { ...counters.redis }, memory: { ...counters.memory } };
}

export function createCacheLayer(input: CacheLayerInput): CacheLayer {
    const { persistence, config, redis } = input;
    const outcomes = new RequestCacheOutcomes();
    const counters = newCounters();
    const memory = new MemoryCacheStore({
        maxEntries: config.lruMaxEntries,
        memoryTtlMs: config.memoryTtlMs,
        clock: input.clock,
    });

    if (!config.enabled) {
        return {
            repositories: {
                expenseRepository: persistence.expenseRepository,
                settlementRepository: persistence.settlementRepository,
                expenseCategoryRepository: persistence.expenseCategoryRepository,
                expenseParticipationRepository: persistence.expenseParticipationRepository,
                budgetRepository: persistence.budgetRepository,
                crossBalanceRepository: persistence.crossBalanceRepository,
                groupMembershipRepository: persistence.groupMembershipRepository,
                loanRepository: persistence.loanRepository,
                householdDebtRepository: persistence.householdDebtRepository,
            },
            reportCache: passThroughReportCache,
            groupViewCache: passThroughGroupViewCache,
            unitOfWork: persistence.unitOfWork,
            outcomes,
            mode: () => "memory",
            health: () => "disabled",
            stats: () => snapshot(counters, 0),
        };
    }

    const store = new FallbackCacheStore({
        primary: redis ? new RedisCacheStore(redis) : undefined,
        fallback: memory,
        isPrimaryUp: () => redis?.state() === "up",
        warn: input.warn,
        onError: () => {
            counters.errors += 1;
        },
        now: input.clock,
    });
    // Un token vive más que cualquier entrada: uno expirado nunca resucita entradas anteriores.
    const tokenTtlMs = Math.max(config.ttlCatalogMs, config.ttlListMs) * 2;
    const tx = new TxScope();
    const invalidator = new CacheInvalidator(store, tx, tokenTtlMs, () => {
        counters.errors += 1;
    });
    const reader = new CachedReader({
        store,
        tx,
        counters,
        outcomes,
        maxEntryBytes: config.maxEntryBytes,
        tokenTtlMs,
    });

    return {
        repositories: {
            expenseRepository: new CachedExpenseRepository(
                persistence.expenseRepository,
                reader,
                invalidator,
                config.ttlListMs,
            ),
            settlementRepository: new CachedSettlementRepository(
                persistence.settlementRepository,
                reader,
                invalidator,
                config.ttlListMs,
            ),
            expenseCategoryRepository: new CachedExpenseCategoryRepository(
                persistence.expenseCategoryRepository,
                reader,
                invalidator,
                config.ttlCatalogMs,
            ),
            expenseParticipationRepository: new InvalidatingParticipationRepository(
                persistence.expenseParticipationRepository,
                persistence.expenseRepository,
                invalidator,
            ),
            budgetRepository: new InvalidatingBudgetRepository(persistence.budgetRepository, invalidator),
            crossBalanceRepository: new InvalidatingCrossBalanceRepository(
                persistence.crossBalanceRepository,
                invalidator,
            ),
            groupMembershipRepository: new InvalidatingMembershipRepository(
                persistence.groupMembershipRepository,
                invalidator,
            ),
            loanRepository: new InvalidatingLoanRepository(persistence.loanRepository, invalidator),
            householdDebtRepository: new InvalidatingHouseholdDebtRepository(
                persistence.householdDebtRepository,
                invalidator,
            ),
        },
        reportCache: new CachedReportStore(reader, config.ttlListMs),
        groupViewCache: new CachedGroupViewStore(reader, config.ttlListMs),
        unitOfWork: new CacheAwareUnitOfWork(persistence.unitOfWork, tx, invalidator),
        outcomes,
        mode: () => store.mode(),
        health: () => (store.mode() === "redis" ? "up" : "degraded"),
        stats: () => snapshot(counters, memory.evictions),
    };
}
