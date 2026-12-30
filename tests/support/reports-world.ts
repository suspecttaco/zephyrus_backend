import { randomUUID } from "node:crypto";
import type { ComputePool } from "../../src/application/compute-pool.js";
import type { ReportCache } from "../../src/application/report-cache.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { GetAnalyticsReport } from "../../src/application/use-cases/reports/get-analytics-report.js";
import { GetBalanceReport } from "../../src/application/use-cases/reports/get-balance-report.js";
import { GetBudgetReport } from "../../src/application/use-cases/reports/get-budget-report.js";
import { GetDistributionReport } from "../../src/application/use-cases/reports/get-distribution-report.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { categoryResolver } from "./category-resolver.js";

export const NOW = new Date("2026-11-24T18:00:00Z");

export interface ReportsWorldOptions {
    computePool?: ComputePool;
    reportCache?: ReportCache;
    maxFacts?: number;
    now?: () => Date;
}

export async function reportsWorld(options: ReportsWorldOptions = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const readerId = randomUUID();
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: readerId, role: GroupRole.READER }),
    );
    const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({
        ownerUserId,
        role,
    });
    const people = {
        groupAdmin: ctx(DEMO_USER_ID),
        member: ctx(OTHER_USER_ID),
        reader: ctx(readerId, UserRole.READER),
        globalAdmin: ctx(randomUUID(), UserRole.SYSTEM_ADMIN),
        outsider: ctx(randomUUID()),
    };
    const shared = {
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        computePool: options.computePool ?? new InlineComputePool(),
        reportCache: options.reportCache,
        maxFacts: options.maxFacts,
    };
    const balance = new GetBalanceReport({
        ...shared,
        crossBalances: repos.crossBalanceRepository,
        accounts: repos.accountRepository,
        installments: repos.installmentPurchaseRepository,
        now: () => NOW,
    });
    const distribution = new GetDistributionReport({
        ...shared,
        accounts: repos.accountRepository,
        categories: categoryResolver(repos),
    });
    const budget = new GetBudgetReport({
        ...shared,
        budgets: repos.budgetRepository,
        categories: categoryResolver(repos),
    });
    const analytics = new GetAnalyticsReport({
        ...shared,
        crossBalances: repos.crossBalanceRepository,
        now: options.now ?? (() => NOW),
    });
    const owes = (debtorId: string, creditorId: string, cents: number) =>
        repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(debtorId, creditorId, Money.fromCents(cents))]);
    return { repos, people, balance, distribution, budget, analytics, owes, readerId };
}

export type ReportsWorld = Awaited<ReturnType<typeof reportsWorld>>;
