import type { InvestmentContributionRecord } from "../../domain/entities/investment-contribution-record.js";
import type {
    IInvestmentContributionRepository,
    InvestmentContributionSearchQuery,
    InvestmentContributionSortField,
} from "../../domain/repositories/investment-contribution-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<
    Record<InvestmentContributionSortField, (contribution: InvestmentContributionRecord) => string | number>
> = {
    id: (contribution) => contribution.id,
    amountInCents: (contribution) => contribution.amount.amountInCents,
    createdAt: (contribution) => contribution.createdAt.getTime(),
};

export class InMemoryInvestmentContributionRepository implements IInvestmentContributionRepository, SnapshotCapable {
    private readonly store = new MemoryStore<InvestmentContributionRecord>();

    search(query: InvestmentContributionSearchQuery): Promise<Page<InvestmentContributionRecord>> {
        const wanted = query.investmentId.toLowerCase();
        const matching = this.store.values().filter((contribution) => {
            if (contribution.investmentId !== wanted) return false;
            return query.userId === undefined || contribution.userId === query.userId.toLowerCase();
        });
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        return Promise.resolve(paginate(sorted, query));
    }

    save(contribution: InvestmentContributionRecord): Promise<void> {
        this.store.set(contribution.id, contribution);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
