import type { HouseholdDebt } from "../../domain/entities/household-debt.js";
import type {
    HouseholdDebtAggregates,
    HouseholdDebtSearchQuery,
    HouseholdDebtSortField,
    IHouseholdDebtRepository,
} from "../../domain/repositories/household-debt-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toHouseholdDebt, toHouseholdDebtRow } from "./row-mappers.js";
import { householdDebtSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<HouseholdDebtSortField, string>> = {
    createdAt: "d.creado_en",
    amountInCents: "d.monto_centavos",
    remainingInCents: "(d.monto_centavos - d.cobrado_centavos)",
};

const OPEN = `"estado" IN ('ACTIVE', 'DISPUTED')`;

interface SumRow {
    total: string | null;
}

interface AggregateRow {
    open: string | null;
    disputed: string | null;
}

export class PostgresHouseholdDebtRepository extends PostgresRepository implements IHouseholdDebtRepository {
    findById(id: string): Promise<HouseholdDebt | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(householdDebtSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toHouseholdDebt(row) : null;
        });
    }

    findByIdForUpdate(id: string): Promise<HouseholdDebt | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.id = :id", { id: id.toLowerCase() })
                .setLock("pessimistic_write")
                .getOne();
            return row ? toHouseholdDebt(row) : null;
        });
    }

    search(query: HouseholdDebtSearchQuery): Promise<Page<HouseholdDebt>> {
        if (!isUuid(query.groupId) || !isUuid(query.visibleTo.userId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const viewer = query.visibleTo.userId.toLowerCase();
            const builder = this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.grupo_id = :groupId", { groupId: query.groupId.toLowerCase() });
            if (!query.visibleTo.manager) {
                builder.andWhere("(d.acreedor_id = :viewer OR d.deudor_id = :viewer)", { viewer });
            }
            if (query.role === "creditor") builder.andWhere("d.acreedor_id = :viewer", { viewer });
            if (query.role === "debtor") builder.andWhere("d.deudor_id = :viewer", { viewer });
            if (query.status !== undefined) builder.andWhere("d.estado = :status", { status: query.status });
            if (query.debtorId !== undefined) {
                builder.andWhere("d.deudor_id = :debtorId", { debtorId: query.debtorId.toLowerCase() });
            }
            if (query.creditorId !== undefined) {
                builder.andWhere("d.acreedor_id = :creditorId", { creditorId: query.creditorId.toLowerCase() });
            }
            if (query.expenseId !== undefined) {
                builder.andWhere("d.gasto_id = :expenseId", { expenseId: query.expenseId.toLowerCase() });
            }
            if (query.from !== undefined) builder.andWhere("d.creado_en >= :from", { from: query.from });
            if (query.to !== undefined) builder.andWhere("d.creado_en < :to", { to: query.to });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "d.id", query.order ?? "desc");
            return pageWithTotal(builder, query, toHouseholdDebt);
        });
    }

    findByExpenseIds(expenseIds: readonly string[]): Promise<HouseholdDebt[]> {
        const ids = expenseIds.filter(isUuid).map((id) => id.toLowerCase());
        if (ids.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.gasto_id = ANY(:ids)", { ids })
                .orderBy("d.creado_en", "ASC")
                .addOrderBy("d.id", "ASC")
                .getMany();
            return rows.map(toHouseholdDebt);
        });
    }

    sumOpenByExpense(expenseId: string): Promise<number> {
        if (!isUuid(expenseId)) return Promise.resolve(0);
        return this.guard(async () => {
            const rows = await this.manager.query<SumRow[]>(
                `SELECT COALESCE(SUM("monto_centavos"), 0) AS "total" FROM "deudas_hogar" WHERE "gasto_id" = $1 AND "estado" <> 'CANCELLED'`,
                [expenseId.toLowerCase()],
            );
            return Number(rows[0].total ?? 0);
        });
    }

    countOpenByGroup(groupId: string): Promise<number> {
        if (!isUuid(groupId)) return Promise.resolve(0);
        return this.guard(() =>
            this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.grupo_id = :groupId AND d.estado IN ('ACTIVE', 'DISPUTED')", {
                    groupId: groupId.toLowerCase(),
                })
                .getCount(),
        );
    }

    countOpenByCreditor(groupId: string, creditorUserId: string): Promise<number> {
        if (!isUuid(groupId) || !isUuid(creditorUserId)) return Promise.resolve(0);
        return this.guard(() =>
            this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.grupo_id = :groupId AND d.acreedor_id = :creditor AND d.estado IN ('ACTIVE', 'DISPUTED')", {
                    groupId: groupId.toLowerCase(),
                    creditor: creditorUserId.toLowerCase(),
                })
                .getCount(),
        );
    }

    findOpenInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.grupo_id = :groupId AND d.estado IN ('ACTIVE', 'DISPUTED')", {
                    groupId: groupId.toLowerCase(),
                })
                .andWhere("(d.acreedor_id = :user OR d.deudor_id = :user)", { user: userId.toLowerCase() })
                .orderBy("d.creado_en", "ASC")
                .addOrderBy("d.id", "ASC")
                .getMany();
            return rows.map(toHouseholdDebt);
        });
    }

    findNotCancelledInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(householdDebtSchema)
                .createQueryBuilder("d")
                .where("d.grupo_id = :groupId AND d.estado <> 'CANCELLED'", { groupId: groupId.toLowerCase() })
                .andWhere("(d.acreedor_id = :user OR d.deudor_id = :user)", { user: userId.toLowerCase() })
                .orderBy("d.creado_en", "ASC")
                .addOrderBy("d.id", "ASC")
                .getMany();
            return rows.map(toHouseholdDebt);
        });
    }

    existsOpenForMember(groupId: string, userId: string): Promise<boolean> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve(false);
        return this.guard(async () => {
            const rows = await this.manager.query<unknown[]>(
                `SELECT 1 FROM "deudas_hogar" WHERE "grupo_id" = $1 AND ${OPEN} AND ("acreedor_id" = $2 OR "deudor_id" = $2) LIMIT 1`,
                [groupId.toLowerCase(), userId.toLowerCase()],
            );
            return rows.length > 0;
        });
    }

    existsOpenInGroup(groupId: string): Promise<boolean> {
        if (!isUuid(groupId)) return Promise.resolve(false);
        return this.guard(async () => {
            const rows = await this.manager.query<unknown[]>(
                `SELECT 1 FROM "deudas_hogar" WHERE "grupo_id" = $1 AND ${OPEN} LIMIT 1`,
                [groupId.toLowerCase()],
            );
            return rows.length > 0;
        });
    }

    existsForUser(userId: string): Promise<boolean> {
        if (!isUuid(userId)) return Promise.resolve(false);
        return this.guard(async () => {
            const rows = await this.manager.query<unknown[]>(
                `SELECT 1 FROM "deudas_hogar" WHERE "acreedor_id" = $1 OR "deudor_id" = $1 LIMIT 1`,
                [userId.toLowerCase()],
            );
            return rows.length > 0;
        });
    }

    aggregates(groupId: string): Promise<HouseholdDebtAggregates> {
        if (!isUuid(groupId)) return Promise.resolve({ openInCents: 0, disputedInCents: 0 });
        return this.guard(async () => {
            const rows = await this.manager.query<AggregateRow[]>(
                `SELECT COALESCE(SUM("monto_centavos" - "cobrado_centavos") FILTER (WHERE ${OPEN}), 0) AS "open",
                        COALESCE(SUM("monto_centavos" - "cobrado_centavos") FILTER (WHERE "estado" = 'DISPUTED'), 0) AS "disputed"
                   FROM "deudas_hogar" WHERE "grupo_id" = $1`,
                [groupId.toLowerCase()],
            );
            return { openInCents: Number(rows[0].open ?? 0), disputedInCents: Number(rows[0].disputed ?? 0) };
        });
    }

    findByIdempotencyKey(actorUserId: string, key: string): Promise<HouseholdDebt | null> {
        if (!isUuid(actorUserId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(householdDebtSchema)
                .findOne({ where: { creado_por: actorUserId.toLowerCase(), clave_idempotencia: key } });
            return row ? toHouseholdDebt(row) : null;
        });
    }

    findIdsInvolving(userId: string): Promise<string[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const wanted = userId.toLowerCase();
            const rows = await this.manager
                .getRepository(householdDebtSchema)
                .find({ where: [{ acreedor_id: wanted }, { deudor_id: wanted }], select: { id: true } });
            return rows.map((row) => row.id);
        });
    }

    // Hogar, gasto, partes, monto y concepto son inmutables: solo lo que cambia con cobros, disputa y anulación se reescribe.
    save(debt: HouseholdDebt): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(householdDebtSchema)
                .values(toHouseholdDebtRow(debt))
                .orUpdate(
                    [
                        "cobrado_centavos",
                        "estado",
                        "disputa_motivo",
                        "disputada_en",
                        "disputa_resolucion",
                        "liquidada_en",
                        "cancelada_en",
                        "fecha_vencimiento",
                        "actualizado_en",
                    ],
                    ["id"],
                )
                .updateEntity(false)
                .execute();
        });
    }
}
