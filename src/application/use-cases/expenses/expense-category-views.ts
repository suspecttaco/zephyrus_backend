import type { Expense } from "../../../domain/entities/expense.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";

export class ExpenseCategoryViews {
    constructor(private readonly categories: Pick<IExpenseCategoryRepository, "findByIds">) {}

    // Una sola lectura por página: el número de consultas no depende de cuántas categorías aparezcan.
    async namesFor(expenses: readonly Expense[]): Promise<Map<string, string>> {
        const found = await this.categories.findByIds([...new Set(expenses.map((expense) => expense.categoryId))]);
        return new Map(found.map((category) => [category.id, category.name]));
    }
}
