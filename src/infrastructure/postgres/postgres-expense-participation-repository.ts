import { IsNull } from "typeorm";
import type { ExpenseParticipation } from "../../domain/entities/expense-participation.js";
import type {
    IExpenseParticipationRepository,
    ParticipationListQuery,
    ParticipationSortField,
} from "../../domain/repositories/expense-participation-repository.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import { applyOrder, chunk, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toParticipation, toParticipationRow } from "./row-mappers.js";
import { expenseParticipationSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const ID_BLOCK_SIZE = 1_000;
const SORT_COLUMNS: Readonly<Record<ParticipationSortField, string>> = {
    id: "p.id",
    amountInCents: "p.monto_centavos",
    createdAt: "p.creado_en",
};

const UUID_FILTERS = ["expenseId", "userId", "groupId"] as const;

export class PostgresExpenseParticipationRepository
    extends PostgresRepository
    implements IExpenseParticipationRepository
{
    findById(id: string, options: ReadOptions = {}): Promise<ExpenseParticipation | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(expenseParticipationSchema)
                .findOne({ where: options.includeDeleted ? { id } : { id, eliminado_en: IsNull() } });
            return row ? toParticipation(row) : null;
        });
    }

    findByExpense(expenseId: string): Promise<ExpenseParticipation[]> {
        return this.findByExpenseIds([expenseId]);
    }

    findByExpenseIds(expenseIds: readonly string[]): Promise<ExpenseParticipation[]> {
        const valid = [...new Set(expenseIds.filter(isUuid))];
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = [];
            for (const block of chunk(valid, ID_BLOCK_SIZE)) {
                rows.push(
                    ...(await this.manager
                        .getRepository(expenseParticipationSchema)
                        .createQueryBuilder("p")
                        .addSelect("p.seq")
                        .where("p.gasto_id IN (:...ids)", { ids: block })
                        .andWhere("p.eliminado_en IS NULL")
                        .getMany()),
                );
            }
            rows.sort((a, b) => Number(BigInt(a.seq ?? "0") - BigInt(b.seq ?? "0")));
            return rows.map(toParticipation);
        });
    }

    findForUserLines(groupId: string, userId: string): Promise<ExpenseParticipation[]> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(expenseParticipationSchema)
                .createQueryBuilder("p")
                .addSelect("p.seq")
                .innerJoin("gastos", "e", "e.id = p.gasto_id")
                .where("e.grupo_id = :groupId AND e.eliminado_en IS NULL", { groupId })
                .andWhere("(e.pagado_por = :userId OR p.usuario_id = :userId)", { userId })
                .andWhere("p.eliminado_en IS NULL")
                .orderBy("p.seq", "ASC")
                .getMany();
            return rows.map(toParticipation);
        });
    }

    list(query: ParticipationListQuery): Promise<Page<ExpenseParticipation>> {
        if (UUID_FILTERS.some((key) => query[key] !== undefined && !isUuid(query[key]))) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager.getRepository(expenseParticipationSchema).createQueryBuilder("p");
            if (!query.includeDeleted) builder.andWhere("p.eliminado_en IS NULL");
            if (query.expenseId !== undefined)
                builder.andWhere("p.gasto_id = :expenseId", { expenseId: query.expenseId });
            if (query.userId !== undefined) builder.andWhere("p.usuario_id = :userId", { userId: query.userId });
            if (query.groupId !== undefined) {
                builder.innerJoin("gastos", "e", "e.id = p.gasto_id").andWhere("e.grupo_id = :groupId", {
                    groupId: query.groupId,
                });
            }
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "p.seq", query.order ?? "asc");
            return pageWithTotal(builder, query, toParticipation);
        });
    }

    save(participation: ExpenseParticipation): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(expenseParticipationSchema)
                .values(toParticipationRow(participation))
                .orUpdate(["gasto_id", "usuario_id", "monto_centavos"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }

    softDelete(id: string, at: Date): Promise<boolean> {
        if (!isUuid(id)) return Promise.resolve(false);
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .update(expenseParticipationSchema)
                .set({ eliminado_en: at })
                .where("id = :id AND eliminado_en IS NULL", { id })
                .execute();
            return (result.affected ?? 0) > 0;
        });
    }

    softDeleteByExpense(expenseId: string, at: Date): Promise<number> {
        if (!isUuid(expenseId)) return Promise.resolve(0);
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .update(expenseParticipationSchema)
                .set({ eliminado_en: at })
                .where("gasto_id = :expenseId AND eliminado_en IS NULL", { expenseId })
                .execute();
            return result.affected ?? 0;
        });
    }
}
