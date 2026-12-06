import type { Budget } from "../../domain/entities/budget.js";
import type {
    BudgetSearchQuery,
    BudgetSortField,
    IBudgetRepository,
} from "../../domain/repositories/budget-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toBudget, toBudgetRow } from "./row-mappers.js";
import { budgetSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<BudgetSortField, string>> = {
    id: "p.id",
    periodStart: "p.periodo_inicio",
    limitAmountInCents: "p.monto_limite_centavos",
    createdAt: "p.creado_en",
};

export class PostgresBudgetRepository extends PostgresRepository implements IBudgetRepository {
    findById(id: string): Promise<Budget | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(budgetSchema).findOne({ where: { id } });
            return row ? toBudget(row) : null;
        });
    }

    search(query: BudgetSearchQuery): Promise<Page<Budget>> {
        if (!isUuid(query.groupId) || (query.categoryId !== undefined && !isUuid(query.categoryId))) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(budgetSchema)
                .createQueryBuilder("p")
                .where("p.grupo_id = :groupId", { groupId: query.groupId });
            if (query.categoryId !== undefined) {
                builder.andWhere("p.categoria_id = :categoryId", { categoryId: query.categoryId });
            }
            if (query.to !== undefined) builder.andWhere("p.periodo_inicio < :to", { to: query.to });
            if (query.from !== undefined) builder.andWhere("p.periodo_fin > :from", { from: query.from });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "periodStart"], "p.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toBudget);
        });
    }

    findOverlapping(groupId: string, categoryId: string, from: Date, to: Date): Promise<Budget[]> {
        if (!isUuid(groupId) || !isUuid(categoryId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(budgetSchema)
                .createQueryBuilder("p")
                .where("p.grupo_id = :groupId AND p.categoria_id = :categoryId", { groupId, categoryId })
                .andWhere("p.periodo_inicio < :to AND p.periodo_fin > :from", { from, to })
                .getMany();
            return rows.map(toBudget);
        });
    }

    existsForCategory(categoryId: string): Promise<boolean> {
        if (!isUuid(categoryId)) return Promise.resolve(false);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(budgetSchema)
                .createQueryBuilder("p")
                .select("p.id")
                .where("p.categoria_id = :categoryId", { categoryId })
                .limit(1)
                .getOne();
            return row !== null;
        });
    }

    // El bloqueo es de transacción: se libera al confirmar o revertir la unidad de trabajo, no antes. Dos altas del mismo
    // hogar y categoría se serializan aquí, de modo que la segunda ya ve el presupuesto confirmado por la primera.
    lockForCreation(groupId: string, categoryId: string): Promise<void> {
        return this.guard(async () => {
            await this.manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
                `presupuestos:${groupId}:${categoryId}`,
            ]);
        });
    }

    save(budget: Budget): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(budgetSchema)
                .values(toBudgetRow(budget))
                .orUpdate(
                    ["grupo_id", "categoria_id", "monto_limite_centavos", "periodo_inicio", "periodo_fin"],
                    ["id"],
                )
                .updateEntity(false)
                .execute();
        });
    }
}
