import { IsNull } from "typeorm";
import type { SettlementPayment } from "../../domain/entities/settlement-payment.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type {
    ISettlementRepository,
    SettlementSearchQuery,
    SettlementSortField,
} from "../../domain/repositories/settlement-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toSettlement, toSettlementRow } from "./row-mappers.js";
import { settlementSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<SettlementSortField, string>> = {
    id: "l.id",
    amountInCents: "l.monto_centavos",
    status: 'l.estado COLLATE "C"',
    createdAt: "l.creado_en",
};

const UUID_FILTERS = ["groupId", "fromUserId", "toUserId"] as const;

export class PostgresSettlementRepository extends PostgresRepository implements ISettlementRepository {
    findById(id: string, options: ReadOptions = {}): Promise<SettlementPayment | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(settlementSchema)
                .findOne({ where: options.includeDeleted ? { id } : { id, eliminado_en: IsNull() } });
            return row ? toSettlement(row) : null;
        });
    }

    search(query: SettlementSearchQuery): Promise<Page<SettlementPayment>> {
        if (UUID_FILTERS.some((key) => query[key] !== undefined && !isUuid(query[key]))) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager.getRepository(settlementSchema).createQueryBuilder("l");
            if (!query.includeDeleted) builder.andWhere("l.eliminado_en IS NULL");
            if (query.groupId !== undefined) builder.andWhere("l.grupo_id = :groupId", { groupId: query.groupId });
            if (query.fromUserId !== undefined) {
                builder.andWhere("l.de_usuario_id = :fromUserId", { fromUserId: query.fromUserId });
            }
            if (query.toUserId !== undefined) {
                builder.andWhere("l.para_usuario_id = :toUserId", { toUserId: query.toUserId });
            }
            if (query.status !== undefined) builder.andWhere("l.estado = :status", { status: query.status });
            if (query.statuses !== undefined) {
                if (query.statuses.length === 0) return { items: [], total: 0 };
                builder.andWhere("l.estado IN (:...statuses)", { statuses: [...query.statuses] });
            }
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "l.seq", query.order ?? "asc");
            return pageWithTotal(builder, query, toSettlement);
        });
    }

    findVerifiedByGroup(groupId: string): Promise<SettlementPayment[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(settlementSchema)
                .createQueryBuilder("l")
                .where("l.grupo_id = :groupId AND l.estado = 'VERIFIED_SETTLED' AND l.eliminado_en IS NULL", {
                    groupId: groupId.toLowerCase(),
                })
                .orderBy("l.creado_en", "ASC")
                .addOrderBy("l.id", "ASC")
                .getMany();
            return rows.map(toSettlement);
        });
    }

    save(settlement: SettlementPayment): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(settlementSchema)
                .values(toSettlementRow(settlement))
                .orUpdate(
                    [
                        "grupo_id",
                        "de_usuario_id",
                        "para_usuario_id",
                        "monto_centavos",
                        "estado",
                        "notas",
                        "pagado_en",
                        "verificado_en",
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
                .update(settlementSchema)
                .set({ eliminado_en: at, actualizado_en: at })
                .where("id = :id AND eliminado_en IS NULL", { id })
                .execute();
            return (result.affected ?? 0) > 0;
        });
    }
}
