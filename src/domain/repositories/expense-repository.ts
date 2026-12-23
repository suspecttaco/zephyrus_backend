import type { Expense } from "../entities/expense.js";
import type { Page, PageQuery, ReadOptions, SortQuery } from "./pagination.js";

export interface ExpenseRange {
    from?: Date;
    to?: Date;
}

export type ExpenseSortField = "id" | "date" | "amountInCents" | "createdAt";

export interface ExpenseSearchQuery extends PageQuery, ExpenseRange, SortQuery<ExpenseSortField> {
    groupId?: string;
    categoryId?: string;
    paidBy?: string;
    includeDeleted?: boolean;
}

export interface ExpenseSumFilter extends ExpenseRange {
    groupId?: string;
    categoryId?: string;
    paidBy?: string;
}

export interface IExpenseRepository {
    findById(id: string, options?: ReadOptions): Promise<Expense | null>;
    search(query: ExpenseSearchQuery): Promise<Page<Expense>>;
    // Suma en centavos de los gastos vigentes que cumplen el filtro, sin paginar.
    sumAmounts(filter: ExpenseSumFilter): Promise<number>;
    listByGroup(groupId: string, range?: ExpenseRange): Promise<Expense[]>;
    // Gastos vigentes del hogar que pagó el usuario o en los que tiene una participación vigente, del más nuevo al más viejo.
    listInvolving(groupId: string, userId: string): Promise<Expense[]>;
    nextFolio(groupId: string): Promise<number>;
    save(expense: Expense): Promise<void>;
    softDelete(id: string, at: Date): Promise<boolean>;
}
