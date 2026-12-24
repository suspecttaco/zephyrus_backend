import type { Budget } from "../../domain/entities/budget.js";
import type { CrossBalance } from "../../domain/entities/cross-balance.js";
import type { ExpenseParticipation } from "../../domain/entities/expense-participation.js";
import type { GroupMembership } from "../../domain/entities/group-membership.js";
import type { CrossBalanceDelta } from "../../domain/cross-balance-deltas.js";
import type { BudgetSearchQuery, IBudgetRepository } from "../../domain/repositories/budget-repository.js";
import type { CrossBalancePair, ICrossBalanceRepository } from "../../domain/repositories/cross-balance-repository.js";
import type {
    IExpenseParticipationRepository,
    ParticipationListQuery,
} from "../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import type {
    GroupMembershipSummary,
    IGroupMembershipRepository,
} from "../../domain/repositories/group-membership-repository.js";
import type { HouseholdDebt } from "../../domain/entities/household-debt.js";
import type {
    HouseholdDebtAggregates,
    HouseholdDebtSearchQuery,
    IHouseholdDebtRepository,
} from "../../domain/repositories/household-debt-repository.js";
import type { Loan } from "../../domain/entities/loan.js";
import type { ILoanRepository, LoanSearchQuery } from "../../domain/repositories/loan-repository.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type { CacheInvalidator } from "./cache-invalidator.js";

const reportScope = (groupId: string): string => `rep:${groupId}`;

export class InvalidatingParticipationRepository implements IExpenseParticipationRepository {
    constructor(
        private readonly inner: IExpenseParticipationRepository,
        private readonly expenses: Pick<IExpenseRepository, "findById">,
        private readonly invalidator: CacheInvalidator,
    ) {}

    findById(id: string, options?: ReadOptions): Promise<ExpenseParticipation | null> {
        return this.inner.findById(id, options);
    }

    findByExpense(expenseId: string): Promise<ExpenseParticipation[]> {
        return this.inner.findByExpense(expenseId);
    }

    findByExpenseIds(expenseIds: readonly string[]): Promise<ExpenseParticipation[]> {
        return this.inner.findByExpenseIds(expenseIds);
    }

    findForUserLines(groupId: string, userId: string): Promise<ExpenseParticipation[]> {
        return this.inner.findForUserLines(groupId, userId);
    }

    list(query: ParticipationListQuery): Promise<Page<ExpenseParticipation>> {
        return this.inner.list(query);
    }

    async save(participation: ExpenseParticipation): Promise<void> {
        await this.inner.save(participation);
        await this.invalidateExpense(participation.expenseId);
    }

    async softDelete(id: string, at: Date): Promise<boolean> {
        const current = await this.inner.findById(id, { includeDeleted: true });
        const deleted = await this.inner.softDelete(id, at);
        if (deleted && current) await this.invalidateExpense(current.expenseId);
        return deleted;
    }

    async softDeleteByExpense(expenseId: string, at: Date): Promise<number> {
        const count = await this.inner.softDeleteByExpense(expenseId, at);
        if (count > 0) await this.invalidateExpense(expenseId);
        return count;
    }

    // La participación no lleva el hogar: se resuelve por su gasto, incluso borrado.
    private async invalidateExpense(expenseId: string): Promise<void> {
        const expense = await this.expenses.findById(expenseId, { includeDeleted: true });
        if (expense) await this.invalidator.invalidate(reportScope(expense.groupId));
    }
}

export class InvalidatingBudgetRepository implements IBudgetRepository {
    constructor(
        private readonly inner: IBudgetRepository,
        private readonly invalidator: CacheInvalidator,
    ) {}

    findById(id: string): Promise<Budget | null> {
        return this.inner.findById(id);
    }

    search(query: BudgetSearchQuery): Promise<Page<Budget>> {
        return this.inner.search(query);
    }

    findOverlapping(groupId: string, categoryId: string, from: Date, to: Date): Promise<Budget[]> {
        return this.inner.findOverlapping(groupId, categoryId, from, to);
    }

    existsForCategory(categoryId: string): Promise<boolean> {
        return this.inner.existsForCategory(categoryId);
    }

    lockForCreation(groupId: string, categoryId: string): Promise<void> {
        return this.inner.lockForCreation(groupId, categoryId);
    }

    async save(budget: Budget): Promise<void> {
        await this.inner.save(budget);
        await this.invalidator.invalidate(reportScope(budget.groupId));
    }
}

export class InvalidatingCrossBalanceRepository implements ICrossBalanceRepository {
    constructor(
        private readonly inner: ICrossBalanceRepository,
        private readonly invalidator: CacheInvalidator,
    ) {}

    findByGroup(groupId: string): Promise<CrossBalance[]> {
        return this.inner.findByGroup(groupId);
    }

    lockGroup(groupId: string): Promise<void> {
        return this.inner.lockGroup(groupId);
    }

    findPairsForUpdate(groupId: string, pairs: readonly CrossBalancePair[]): Promise<CrossBalance[]> {
        return this.inner.findPairsForUpdate(groupId, pairs);
    }

    async applyDeltas(groupId: string, deltas: readonly CrossBalanceDelta[]): Promise<void> {
        await this.inner.applyDeltas(groupId, deltas);
        await this.invalidator.invalidate(reportScope(groupId));
    }
}

export class InvalidatingMembershipRepository implements IGroupMembershipRepository {
    constructor(
        private readonly inner: IGroupMembershipRepository,
        private readonly invalidator: CacheInvalidator,
    ) {}

    find(groupId: string, userId: string): Promise<GroupMembership | null> {
        return this.inner.find(groupId, userId);
    }

    findActive(groupId: string, userId: string): Promise<GroupMembership | null> {
        return this.inner.findActive(groupId, userId);
    }

    findByGroup(groupId: string): Promise<GroupMembership[]> {
        return this.inner.findByGroup(groupId);
    }

    findByUser(userId: string): Promise<GroupMembership[]> {
        return this.inner.findByUser(userId);
    }

    summarizeByGroups(groupIds: readonly string[], userId: string): Promise<Map<string, GroupMembershipSummary>> {
        return this.inner.summarizeByGroups(groupIds, userId);
    }

    async save(membership: GroupMembership): Promise<void> {
        await this.inner.save(membership);
        await this.invalidator.invalidate(reportScope(membership.groupId));
    }

    async insert(membership: GroupMembership): Promise<void> {
        await this.inner.insert(membership);
        await this.invalidator.invalidate(reportScope(membership.groupId));
    }

    async remove(groupId: string, userId: string): Promise<void> {
        await this.inner.remove(groupId, userId);
        await this.invalidator.invalidate(reportScope(groupId));
    }
}

export class InvalidatingLoanRepository implements ILoanRepository {
    constructor(
        private readonly inner: ILoanRepository,
        private readonly invalidator: CacheInvalidator,
    ) {}

    findById(id: string): Promise<Loan | null> {
        return this.inner.findById(id);
    }

    findByGroup(groupId: string): Promise<Loan[]> {
        return this.inner.findByGroup(groupId);
    }

    search(query: LoanSearchQuery): Promise<Page<Loan>> {
        return this.inner.search(query);
    }

    async save(loan: Loan): Promise<void> {
        await this.inner.save(loan);
        await this.invalidator.invalidate(reportScope(loan.groupId));
    }
}

// Una disputa no mueve saldos y por tanto no pasa por applyDeltas, pero cambia disputedDebtsInCents del reporte.
export class InvalidatingHouseholdDebtRepository implements IHouseholdDebtRepository {
    constructor(
        private readonly inner: IHouseholdDebtRepository,
        private readonly invalidator: CacheInvalidator,
    ) {}

    findById(id: string): Promise<HouseholdDebt | null> {
        return this.inner.findById(id);
    }

    findByIdForUpdate(id: string): Promise<HouseholdDebt | null> {
        return this.inner.findByIdForUpdate(id);
    }

    search(query: HouseholdDebtSearchQuery): Promise<Page<HouseholdDebt>> {
        return this.inner.search(query);
    }

    findByExpenseIds(expenseIds: readonly string[]): Promise<HouseholdDebt[]> {
        return this.inner.findByExpenseIds(expenseIds);
    }

    sumOpenByExpense(expenseId: string): Promise<number> {
        return this.inner.sumOpenByExpense(expenseId);
    }

    countOpenByGroup(groupId: string): Promise<number> {
        return this.inner.countOpenByGroup(groupId);
    }

    countOpenByCreditor(groupId: string, creditorUserId: string): Promise<number> {
        return this.inner.countOpenByCreditor(groupId, creditorUserId);
    }

    findOpenInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]> {
        return this.inner.findOpenInvolving(groupId, userId);
    }

    findNotCancelledInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]> {
        return this.inner.findNotCancelledInvolving(groupId, userId);
    }

    existsOpenForMember(groupId: string, userId: string): Promise<boolean> {
        return this.inner.existsOpenForMember(groupId, userId);
    }

    existsOpenInGroup(groupId: string): Promise<boolean> {
        return this.inner.existsOpenInGroup(groupId);
    }

    existsForUser(userId: string): Promise<boolean> {
        return this.inner.existsForUser(userId);
    }

    findIdsInvolving(userId: string): Promise<string[]> {
        return this.inner.findIdsInvolving(userId);
    }

    aggregates(groupId: string): Promise<HouseholdDebtAggregates> {
        return this.inner.aggregates(groupId);
    }

    findByIdempotencyKey(actorUserId: string, key: string): Promise<HouseholdDebt | null> {
        return this.inner.findByIdempotencyKey(actorUserId, key);
    }

    async save(debt: HouseholdDebt): Promise<void> {
        await this.inner.save(debt);
        await this.invalidator.invalidate(reportScope(debt.groupId));
    }
}
