import { Expense } from "../../domain/entities/expense.js";
import { PersistenceError } from "../../domain/errors.js";
import type {
    ExpenseRange,
    ExpenseSearchQuery,
    ExpenseSortField,
    ExpenseSumFilter,
    IExpenseRepository,
} from "../../domain/repositories/expense-repository.js";
import type { Page, ReadOptions, SortQuery } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sameDeletion, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<ExpenseSortField, (expense: Expense) => string | number>> = {
    id: (expense) => expense.id,
    date: (expense) => expense.date.getTime(),
    amountInCents: (expense) => expense.amount.amountInCents,
    createdAt: (expense) => expense.createdAt.getTime(),
};

type Filter = ExpenseRange &
    SortQuery<ExpenseSortField> & {
        groupId?: string;
        categoryId?: string;
        paidBy?: string;
        includeDeleted?: boolean;
    };

export class InMemoryExpenseRepository implements IExpenseRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Expense>();
    private participations: { expenseIdsOfUser(userId: string): Set<string> } | undefined;

    // Las participaciones dependen de los gastos para el hogar, así que el vínculo inverso se enchufa al armar los repositorios.
    attachParticipations(source: { expenseIdsOfUser(userId: string): Set<string> }): void {
        this.participations = source;
    }

    findById(id: string, options: ReadOptions = {}): Promise<Expense | null> {
        const expense = this.store.get(id);
        return Promise.resolve(expense && (options.includeDeleted || !expense.isDeleted()) ? expense : null);
    }

    search(query: ExpenseSearchQuery): Promise<Page<Expense>> {
        return Promise.resolve(paginate(this.matching(query), query));
    }

    sumAmounts(filter: ExpenseSumFilter): Promise<number> {
        return attempt(() => {
            const total = this.matching(filter).reduce((sum, expense) => sum + expense.amount.amountInCents, 0);
            if (!Number.isSafeInteger(total)) {
                throw new PersistenceError("aggregated amount is outside the safe integer range");
            }
            return total;
        });
    }

    listByGroup(groupId: string, range: ExpenseRange = {}): Promise<Expense[]> {
        return Promise.resolve(this.matching({ ...range, groupId }));
    }

    listInvolving(groupId: string, userId: string): Promise<Expense[]> {
        const participating = this.participations?.expenseIdsOfUser(userId) ?? new Set<string>();
        return Promise.resolve(
            this.matching({ groupId }).filter((expense) => expense.paidBy === userId || participating.has(expense.id)),
        );
    }

    nextFolio(groupId: string): Promise<number> {
        let highest = 0;
        for (const expense of this.store.values()) {
            if (expense.groupId === groupId && expense.folio > highest) highest = expense.folio;
        }
        return Promise.resolve(highest + 1);
    }

    save(expense: Expense): Promise<void> {
        const stored = this.store.get(expense.id);
        const next =
            stored && !sameDeletion(stored.deletedAt, expense.deletedAt)
                ? Expense.restore({ ...expense.toProps(), deletedAt: stored.deletedAt })
                : expense;
        this.store.set(expense.id, next);
        return Promise.resolve();
    }

    softDelete(id: string, at: Date): Promise<boolean> {
        return attempt(() => {
            const stored = this.store.get(id);
            if (!stored || stored.isDeleted()) return false;
            this.store.set(id, stored.softDeleted(at));
            return true;
        });
    }

    matchingActive(groupId: string): Expense[] {
        return this.matching({ groupId });
    }

    groupIdOf(expenseId: string): string | undefined {
        return this.store.get(expenseId)?.groupId;
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private matching(filter: Filter): Expense[] {
        const matching = this.store.values().filter((expense) => {
            if (!filter.includeDeleted && expense.isDeleted()) return false;
            if (filter.groupId !== undefined && expense.groupId !== filter.groupId) return false;
            if (filter.categoryId !== undefined && expense.categoryId !== filter.categoryId) return false;
            if (filter.paidBy !== undefined && expense.paidBy !== filter.paidBy) return false;
            if (filter.from !== undefined && expense.date.getTime() < filter.from.getTime()) return false;
            if (filter.to !== undefined && expense.date.getTime() >= filter.to.getTime()) return false;
            return true;
        });
        return sortedBy(matching, SORT_KEYS[filter.sortBy ?? "date"], filter.order ?? "desc");
    }
}
