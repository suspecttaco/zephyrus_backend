import { In, type SelectQueryBuilder } from "typeorm";
import type { ExpenseCategory } from "../../domain/entities/expense-category.js";
import type {
    CategoryListQuery,
    CategorySortField,
    IExpenseCategoryRepository,
} from "../../domain/repositories/expense-category-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { stripAccents } from "../../domain/search-text.js";
import { foldedSql } from "./accent-folding.js";
import { containsPattern } from "./like.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toExpenseCategory, toExpenseCategoryRow } from "./row-mappers.js";
import { expenseCategorySchema, type ExpenseCategoryRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<CategorySortField, string>> = {
    id: "c.id",
    name: 'c.nombre COLLATE "C"',
    createdAt: "c.creado_en",
};

function applyNameFilter(builder: SelectQueryBuilder<ExpenseCategoryRow>, q: string): void {
    const needle = stripAccents(q);
    if (needle === "") {
        builder.andWhere("FALSE");
        return;
    }
    builder.andWhere(`${foldedSql("c.nombre")} ILIKE :q ESCAPE '\\'`, { q: containsPattern(needle) });
}

export class PostgresExpenseCategoryRepository extends PostgresRepository implements IExpenseCategoryRepository {
    findById(id: string): Promise<ExpenseCategory | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(expenseCategorySchema).findOne({ where: { id } });
            return row ? toExpenseCategory(row) : null;
        });
    }

    findByIds(ids: readonly string[]): Promise<ExpenseCategory[]> {
        const valid = [...new Set(ids)].filter(isUuid);
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(expenseCategorySchema).findBy({ id: In(valid) });
            return rows.map(toExpenseCategory);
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

    listAll(): Promise<ExpenseCategory[]> {
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(expenseCategorySchema)
                .createQueryBuilder("c")
                .orderBy(SORT_COLUMNS.createdAt, "ASC")
                .addOrderBy("c.seq", "ASC")
                .getMany();
            return rows.map(toExpenseCategory);
        });
    }

    list(query: CategoryListQuery): Promise<Page<ExpenseCategory>> {
        return this.guard(async () => {
            const builder = this.manager.getRepository(expenseCategorySchema).createQueryBuilder("c");
            if (query.q !== undefined) applyNameFilter(builder, query.q);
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
