import { Investment } from "../../domain/entities/investment.js";
import type {
    IInvestmentRepository,
    InvestmentSearchQuery,
    InvestmentSortField,
} from "../../domain/repositories/investment-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<InvestmentSortField, (investment: Investment) => string | number>> = {
    id: (investment) => investment.id,
    name: (investment) => investment.name,
    investedInCents: (investment) => investment.investedAmount.amountInCents,
    createdAt: (investment) => investment.createdAt.getTime(),
};

// Investment es mutable: se guarda y se entrega una copia para que el rollback del snapshot restaure el estado previo.
const copyOf = (investment: Investment): Investment => Investment.restore(investment.toProps());

export class InMemoryInvestmentRepository implements IInvestmentRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Investment>();

    findById(id: string): Promise<Investment | null> {
        const investment = this.store.get(id.toLowerCase());
        return Promise.resolve(investment ? copyOf(investment) : null);
    }

    findByGroup(groupId: string): Promise<Investment[]> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((investment) => investment.groupId === wanted)
                .map(copyOf),
        );
    }

    search(query: InvestmentSearchQuery): Promise<Page<Investment>> {
        const matching = this.store.values().filter((investment) => {
            if (query.groupId !== undefined && investment.groupId !== query.groupId.toLowerCase()) return false;
            if (query.status !== undefined && investment.currentStatus !== query.status) return false;
            return true;
        });
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map(copyOf), total: page.total });
    }

    save(investment: Investment): Promise<void> {
        this.store.set(investment.id, copyOf(investment));
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
