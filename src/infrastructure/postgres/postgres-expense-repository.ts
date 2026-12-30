import { IsNull } from "typeorm";
import type { Expense } from "../../domain/entities/expense.js";
import type {
    ExpenseRange,
    ExpenseSearchQuery,
    ExpenseSortField,
    ExpenseSumFilter,
    IExpenseRepository,
} from "../../domain/repositories/expense-repository.js";
import type { Page, ReadOptions, SortQuery } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toExpense, toExpenseRow } from "./row-mappers.js";
import { toSafeInteger } from "./safe-integer.js";
import { expenseSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<ExpenseSortField, string>> = {
    id: "e.id",
    date: "e.fecha",
    amountInCents: "e.monto_centavos",
    createdAt: "e.creado_en",
};

type Filter = ExpenseRange &
    SortQuery<ExpenseSortField> & {
        groupId?: string;
        categoryId?: string;
        paidBy?: string;
        includeDeleted?: boolean;
    };

const UUID_FILTERS = ["groupId", "categoryId", "paidBy"] as const;

export class PostgresExpenseRepository extends PostgresRepository implements IExpenseRepository {
    findById(id: string, options: ReadOptions = {}): Promise<Expense | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(expenseSchema)
                .findOne({ where: options.includeDeleted ? { id } : { id, eliminado_en: IsNull() } });
            return row ? toExpense(row) : null;
        });
    }

    search(query: ExpenseSearchQuery): Promise<Page<Expense>> {
        if (this.hasMalformedFilter(query)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = applyOrder(
                this.filtered(query),
                SORT_COLUMNS[query.sortBy ?? "date"],
                "e.seq",
                query.order ?? "desc",
            );
            return pageWithTotal(builder, query, toExpense);
        });
    }

    sumAmounts(filter: ExpenseSumFilter): Promise<number> {
        if (this.hasMalformedFilter(filter)) return Promise.resolve(0);
        return this.guard(async () => {
            const row = await this.filtered(filter)
                .select("SUM(e.monto_centavos)", "total")
                .getRawOne<{ total: string | null }>();
            return toSafeInteger(row?.total);
        });
    }

    listByGroup(groupId: string, range: ExpenseRange = {}): Promise<Expense[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.filtered({ ...range, groupId })
                .orderBy("e.fecha", "DESC")
                .addOrderBy("e.seq", "DESC")
                .getMany();
            return rows.map(toExpense);
        });
    }

    listInvolving(groupId: string, userId: string): Promise<Expense[]> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.filtered({ groupId })
                .andWhere(
                    `(e.pagado_por = :userId OR EXISTS (SELECT 1 FROM participaciones_gasto p
                        WHERE p.gasto_id = e.id AND p.usuario_id = :userId AND p.eliminado_en IS NULL))`,
                    { userId },
                )
                .orderBy("e.fecha", "DESC")
                .addOrderBy("e.seq", "DESC")
                .getMany();
            return rows.map(toExpense);
        });
    }

    nextFolio(groupId: string): Promise<number> {
        if (!isUuid(groupId)) return Promise.resolve(1);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(expenseSchema)
                .createQueryBuilder("e")
                .select('COALESCE(MAX(e."folio"), 0) + 1', "next")
                .where("e.grupo_id = :groupId", { groupId })
                .getRawOne<{ next: number | string }>();
            return Number(row?.next ?? 1);
        });
    }

    save(expense: Expense): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(expenseSchema)
                .values(toExpenseRow(expense))
                .orUpdate(
                    [
                        "grupo_id",
                        "pagado_por",
                        "categoria_id",
                        "categoria_propia_id",
                        "lista_compras_id",
                        "descripcion",
                        "notas",
                        "monto_centavos",
                        "fecha",
                        "actualizado_en",
                    ],
                    ["id"],
                )
                .updateEntity(false)
                .execute();
        });
    }

    softDelete(id: string, at: Date): Promise<boolean> {
        if (!isUuid(id)) return Promise.resolve(false);
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .update(expenseSchema)
                .set({ eliminado_en: at, actualizado_en: at })
                .where("id = :id AND eliminado_en IS NULL", { id })
                .execute();
            return (result.affected ?? 0) > 0;
        });
    }

    private hasMalformedFilter(filter: Filter): boolean {
        return UUID_FILTERS.some((key) => filter[key] !== undefined && !isUuid(filter[key]));
    }

    private filtered(filter: Filter) {
        const builder = this.manager.getRepository(expenseSchema).createQueryBuilder("e");
        if (!filter.includeDeleted) builder.andWhere("e.eliminado_en IS NULL");
        if (filter.groupId !== undefined) builder.andWhere("e.grupo_id = :groupId", { groupId: filter.groupId });
        if (filter.categoryId !== undefined) {
            // En dos ramas y no con COALESCE: así siguen sirviendo los índices de cada columna.
            builder.andWhere(
                "(e.categoria_propia_id = :categoryId OR (e.categoria_propia_id IS NULL AND e.categoria_id = :categoryId))",
                { categoryId: filter.categoryId },
            );
        }
        if (filter.paidBy !== undefined) builder.andWhere("e.pagado_por = :paidBy", { paidBy: filter.paidBy });
        if (filter.from !== undefined) builder.andWhere("e.fecha >= :from", { from: filter.from });
        if (filter.to !== undefined) builder.andWhere("e.fecha < :to", { to: filter.to });
        return builder;
    }
}
