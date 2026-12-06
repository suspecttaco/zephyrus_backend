import type { LoanPayment } from "../../domain/entities/loan-payment.js";
import type {
    ILoanPaymentRepository,
    LoanPaymentSearchQuery,
    LoanPaymentSortField,
} from "../../domain/repositories/loan-payment-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<LoanPaymentSortField, (payment: LoanPayment) => string | number>> = {
    id: (payment) => payment.id,
    amountInCents: (payment) => payment.amount.amountInCents,
    createdAt: (payment) => payment.createdAt.getTime(),
};

export class InMemoryLoanPaymentRepository implements ILoanPaymentRepository, SnapshotCapable {
    private readonly store = new MemoryStore<LoanPayment>();

    search(query: LoanPaymentSearchQuery): Promise<Page<LoanPayment>> {
        const wanted = query.loanId.toLowerCase();
        const matching = this.store.values().filter((payment) => payment.loanId === wanted);
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        return Promise.resolve(paginate(sorted, query));
    }

    findByLoan(loanId: string): Promise<LoanPayment[]> {
        const wanted = loanId.toLowerCase();
        return Promise.resolve(this.store.values().filter((payment) => payment.loanId === wanted));
    }

    findByGroup(groupId: string): Promise<LoanPayment[]> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((payment) => payment.groupId === wanted)
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)),
        );
    }

    save(payment: LoanPayment): Promise<void> {
        this.store.set(payment.id, payment);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
