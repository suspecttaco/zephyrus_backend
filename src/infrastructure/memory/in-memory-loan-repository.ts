import { Loan } from "../../domain/entities/loan.js";
import type { ILoanRepository, LoanSearchQuery, LoanSortField } from "../../domain/repositories/loan-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<LoanSortField, (loan: Loan) => string | number>> = {
    id: (loan) => loan.id,
    amountInCents: (loan) => loan.loanedAmount.amountInCents,
    status: (loan) => loan.currentStatus,
    createdAt: (loan) => loan.createdAt.getTime(),
};

// Loan es mutable: se guarda y se entrega una copia para que el rollback del snapshot restaure el estado previo.
const copyOf = (loan: Loan): Loan => Loan.restore(loan.toProps());

export class InMemoryLoanRepository implements ILoanRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Loan>();

    findById(id: string): Promise<Loan | null> {
        const loan = this.store.get(id.toLowerCase());
        return Promise.resolve(loan ? copyOf(loan) : null);
    }

    findByGroup(groupId: string): Promise<Loan[]> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((loan) => loan.groupId === wanted)
                .map(copyOf),
        );
    }

    search(query: LoanSearchQuery): Promise<Page<Loan>> {
        const matching = this.store.values().filter((loan) => {
            if (query.groupId !== undefined && loan.groupId !== query.groupId.toLowerCase()) return false;
            if (query.lenderId !== undefined && loan.lenderId !== query.lenderId.toLowerCase()) return false;
            if (query.borrowerId !== undefined && loan.borrowerId !== query.borrowerId.toLowerCase()) return false;
            if (query.status !== undefined && loan.currentStatus !== query.status) return false;
            if (query.partyUserId !== undefined) {
                const party = query.partyUserId.toLowerCase();
                if (loan.lenderId !== party && loan.borrowerId !== party) return false;
            }
            return true;
        });
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map(copyOf), total: page.total });
    }

    save(loan: Loan): Promise<void> {
        this.store.set(loan.id, copyOf(loan));
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
