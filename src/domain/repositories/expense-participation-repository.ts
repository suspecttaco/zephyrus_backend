import type { ExpenseParticipation } from "../entities/expense-participation.js";
import type { Page, PageQuery, ReadOptions, SortQuery } from "./pagination.js";

export type ParticipationSortField = "id" | "amountInCents" | "createdAt";

export interface ParticipationListQuery extends PageQuery, SortQuery<ParticipationSortField> {
    expenseId?: string;
    userId?: string;
    groupId?: string;
    includeDeleted?: boolean;
}

export interface IExpenseParticipationRepository {
    findById(id: string, options?: ReadOptions): Promise<ExpenseParticipation | null>;
    findByExpense(expenseId: string): Promise<ExpenseParticipation[]>;
    findByExpenseIds(expenseIds: readonly string[]): Promise<ExpenseParticipation[]>;
    // Participaciones vigentes de los gastos vigentes del hogar que pagó el usuario (todas) o donde participa (la suya), en orden de alta.
    findForUserLines(groupId: string, userId: string): Promise<ExpenseParticipation[]>;
    list(query: ParticipationListQuery): Promise<Page<ExpenseParticipation>>;
    save(participation: ExpenseParticipation): Promise<void>;
    softDelete(id: string, at: Date): Promise<boolean>;
    softDeleteByExpense(expenseId: string, at: Date): Promise<number>;
}
