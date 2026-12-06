import type { InvestmentReturnRecord } from "../../domain/entities/investment-return-record.js";
import type {
    IInvestmentReturnRepository,
    InvestmentReturnSearchQuery,
    InvestmentReturnSortField,
} from "../../domain/repositories/investment-return-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<InvestmentReturnSortField, (record: InvestmentReturnRecord) => string | number>> = {
    id: (record) => record.id,
    amountInCents: (record) => record.amountInCents,
    createdAt: (record) => record.createdAt.getTime(),
};

export class InMemoryInvestmentReturnRepository implements IInvestmentReturnRepository, SnapshotCapable {
    private readonly store = new MemoryStore<InvestmentReturnRecord>();

    search(query: InvestmentReturnSearchQuery): Promise<Page<InvestmentReturnRecord>> {
        const wanted = query.investmentId.toLowerCase();
        const matching = this.store.values().filter((record) => record.investmentId === wanted);
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        return Promise.resolve(paginate(sorted, query));
    }

    save(investmentReturn: InvestmentReturnRecord): Promise<void> {
        this.store.set(investmentReturn.id, investmentReturn);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
