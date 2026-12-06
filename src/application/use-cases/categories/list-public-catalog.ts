import type { ExpenseCategory } from "../../../domain/entities/expense-category.js";
import type {
    CategoryListQuery,
    IExpenseCategoryRepository,
} from "../../../domain/repositories/expense-category-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";

// Las categorías son un catálogo global sin propietario ni datos personales, por eso no exige contexto.
export class ListPublicCatalog {
    constructor(private readonly categories: IExpenseCategoryRepository) {}

    execute(query: CategoryListQuery): Promise<Page<ExpenseCategory>> {
        return this.categories.list(query);
    }
}
