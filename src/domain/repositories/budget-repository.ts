import type { Budget } from "../entities/budget.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type BudgetSortField = "id" | "periodStart" | "limitAmountInCents" | "createdAt";

export interface BudgetSearchQuery extends PageQuery, SortQuery<BudgetSortField> {
    groupId: string;
    categoryId?: string;
    from?: Date;
    to?: Date;
}

export interface IBudgetRepository {
    findById(id: string): Promise<Budget | null>;
    search(query: BudgetSearchQuery): Promise<Page<Budget>>;
    findOverlapping(groupId: string, categoryId: string, from: Date, to: Date): Promise<Budget[]>;
    existsForCategory(categoryId: string): Promise<boolean>;
    // Serializa las altas concurrentes del mismo hogar y categoría; sin efecto donde la unidad de trabajo ya serializa.
    lockForCreation(groupId: string, categoryId: string): Promise<void>;
    save(budget: Budget): Promise<void>;
}
