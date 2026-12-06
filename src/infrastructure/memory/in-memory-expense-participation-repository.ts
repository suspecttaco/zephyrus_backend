import { ExpenseParticipation } from "../../domain/entities/expense-participation.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    IExpenseParticipationRepository,
    ParticipationListQuery,
    ParticipationSortField,
} from "../../domain/repositories/expense-participation-repository.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type { InMemoryExpenseRepository } from "./in-memory-expense-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sameDeletion, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<ParticipationSortField, (participation: ExpenseParticipation) => string | number>> = {
    id: (participation) => participation.id,
    amountInCents: (participation) => participation.amount.amountInCents,
    createdAt: (participation) => participation.createdAt.getTime(),
};

export class InMemoryExpenseParticipationRepository implements IExpenseParticipationRepository, SnapshotCapable {
    private readonly store = new MemoryStore<ExpenseParticipation>();

    constructor(private readonly expenses: InMemoryExpenseRepository) {}

    findById(id: string, options: ReadOptions = {}): Promise<ExpenseParticipation | null> {
        const participation = this.store.get(id);
        return Promise.resolve(
            participation && (options.includeDeleted || !participation.isDeleted()) ? participation : null,
        );
    }

    findByExpense(expenseId: string): Promise<ExpenseParticipation[]> {
        return Promise.resolve(this.active().filter((participation) => participation.expenseId === expenseId));
    }

    findByExpenseIds(expenseIds: readonly string[]): Promise<ExpenseParticipation[]> {
        const wanted = new Set(expenseIds);
        return Promise.resolve(this.active().filter((participation) => wanted.has(participation.expenseId)));
    }

    findForUserLines(groupId: string, userId: string): Promise<ExpenseParticipation[]> {
        const paidByUser = new Set(
            this.expenses
                .matchingActive(groupId)
                .filter((expense) => expense.paidBy === userId)
                .map((expense) => expense.id),
        );
        const inGroup = new Set(this.expenses.matchingActive(groupId).map((expense) => expense.id));
        return Promise.resolve(
            this.active().filter(
                (participation) =>
                    inGroup.has(participation.expenseId) &&
                    (paidByUser.has(participation.expenseId) || participation.userId === userId),
            ),
        );
    }

    expenseIdsOfUser(userId: string): Set<string> {
        return new Set(
            this.active()
                .filter((participation) => participation.userId === userId)
                .map((participation) => participation.expenseId),
        );
    }

    list(query: ParticipationListQuery): Promise<Page<ExpenseParticipation>> {
        const matching = this.store.values().filter((participation) => {
            if (!query.includeDeleted && participation.isDeleted()) return false;
            if (query.expenseId !== undefined && participation.expenseId !== query.expenseId) return false;
            if (query.userId !== undefined && participation.userId !== query.userId) return false;
            if (query.groupId !== undefined && this.expenses.groupIdOf(participation.expenseId) !== query.groupId) {
                return false;
            }
            return true;
        });
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "asc");
        return Promise.resolve(paginate(sorted, query));
    }

    save(participation: ExpenseParticipation): Promise<void> {
        const stored = this.store.get(participation.id);
        const next =
            stored && !sameDeletion(stored.deletedAt, participation.deletedAt)
                ? ExpenseParticipation.restore({ ...participation.toProps(), deletedAt: stored.deletedAt })
                : participation;
        const duplicate =
            !next.isDeleted() &&
            this.active().some(
                (other) => other.id !== next.id && other.expenseId === next.expenseId && other.userId === next.userId,
            );
        if (duplicate) {
            return Promise.reject(new UniqueConstraintViolationError("participant already in the expense"));
        }
        this.store.set(participation.id, next);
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

    softDeleteByExpense(expenseId: string, at: Date): Promise<number> {
        return attempt(() => {
            const marked = this.active()
                .filter((participation) => participation.expenseId === expenseId)
                .map((participation) => participation.softDeleted(at));
            for (const participation of marked) this.store.set(participation.id, participation);
            return marked.length;
        });
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private active(): ExpenseParticipation[] {
        return this.store.values().filter((participation) => !participation.isDeleted());
    }
}
