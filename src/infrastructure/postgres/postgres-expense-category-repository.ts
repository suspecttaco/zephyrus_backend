import type { ExpenseCategory } from "../../domain/entities/expense-category.js";
import type {
    CategoryListQuery,
    CategorySortField,
    IExpenseCategoryRepository,
} from "../../domain/repositories/expense-category-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toExpenseCategory, toExpenseCategoryRow } from "./row-mappers.js";
import { expenseCategorySchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

// Los comodines de LIKE se escapan para que `q` sea siempre una subcadena literal.
function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

const SORT_COLUMNS: Readonly<Record<CategorySortField, string>> = {
    id: "c.id",
    name: 'c.nombre COLLATE "C"',
    createdAt: "c.creado_en",
};

export class PostgresExpenseCategoryRepository extends PostgresRepository implements IExpenseCategoryRepository {
    findById(id: string): Promise<ExpenseCategory | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(expenseCategorySchema).findOne({ where: { id } });
            return row ? toExpenseCategory(row) : null;
        });
    }

    findByName(name: string): Promise<ExpenseCategory | null> {
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(expenseCategorySchema)
                .createQueryBuilder("c")
                .where("lower(c.nombre) = lower(:name)", { name })
                .getOne();
            return row ? toExpenseCategory(row) : null;
        });
    }

    list(query: CategoryListQuery): Promise<Page<ExpenseCategory>> {
        return this.guard(async () => {
            const builder = this.manager.getRepository(expenseCategorySchema).createQueryBuilder("c");
            if (query.q !== undefined) {
                builder.andWhere("c.nombre ILIKE :q ESCAPE '\\'", { q: `%${escapeLike(query.q)}%` });
            }
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "c.seq", query.order ?? "asc");
            return pageWithTotal(builder, query, toExpenseCategory);
        });
    }

    save(category: ExpenseCategory): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(expenseCategorySchema).upsert(toExpenseCategoryRow(category), ["id"]);
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(expenseCategorySchema).delete({ id });
        });
    }
}
