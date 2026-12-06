import { PROJECTION_NAME } from "../../application/projections/household-summary-projector.js";
import { SettlementStatus } from "../../domain/enums.js";
import { assembleSummary } from "../../domain/household-summary.js";
import type { ExpenseAggregates, StatusAggregate } from "../../domain/household-summary.js";
import type {
    HouseholdSummary,
    IHouseholdProjectionRepository,
    ProjectedExpense,
    ProjectedSettlement,
    SummaryFilter,
} from "../../domain/repositories/household-projection-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { centsTransformer } from "./value-transformers.js";
import { isUuid } from "./uuid.js";

// Constante propia de este recurso, distinta del candado de append de eventos (7_300_201).
const PROJECTION_LOCK = 7_300_301;

const UPSERT_EXPENSE = `INSERT INTO "proy_gastos" ("gasto_id", "grupo_id", "categoria_id", "pagado_por", "monto_centavos", "fecha", "eliminado", "ultima_seq")
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
ON CONFLICT ("gasto_id") DO UPDATE SET
    "grupo_id" = EXCLUDED."grupo_id", "categoria_id" = EXCLUDED."categoria_id", "pagado_por" = EXCLUDED."pagado_por",
    "monto_centavos" = EXCLUDED."monto_centavos", "fecha" = EXCLUDED."fecha", "eliminado" = EXCLUDED."eliminado",
    "ultima_seq" = EXCLUDED."ultima_seq"
WHERE "proy_gastos"."ultima_seq" < EXCLUDED."ultima_seq"`;

const UPSERT_SETTLEMENT = `INSERT INTO "proy_liquidaciones" ("liquidacion_id", "grupo_id", "de_usuario_id", "a_usuario_id", "monto_centavos", "estado", "eliminado", "ultima_seq")
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
ON CONFLICT ("liquidacion_id") DO UPDATE SET
    "grupo_id" = EXCLUDED."grupo_id", "de_usuario_id" = EXCLUDED."de_usuario_id", "a_usuario_id" = EXCLUDED."a_usuario_id",
    "monto_centavos" = EXCLUDED."monto_centavos", "estado" = EXCLUDED."estado", "eliminado" = EXCLUDED."eliminado",
    "ultima_seq" = EXCLUDED."ultima_seq"
WHERE "proy_liquidaciones"."ultima_seq" < EXCLUDED."ultima_seq"`;

const ADVANCE_CHECKPOINT = `INSERT INTO "proyecciones_checkpoint" ("nombre", "ultima_seq", "actualizado_en")
VALUES ($1, $2, now())
ON CONFLICT ("nombre") DO UPDATE SET "ultima_seq" = EXCLUDED."ultima_seq", "actualizado_en" = EXCLUDED."actualizado_en"
WHERE "proyecciones_checkpoint"."ultima_seq" < EXCLUDED."ultima_seq"`;

const READ_CHECKPOINT = `SELECT "ultima_seq" FROM "proyecciones_checkpoint" WHERE "nombre" = $1`;

interface ExpenseAggregateRow {
    categoria_id: string | null;
    pagado_por: string | null;
    n: string;
    total: string;
    por_categoria: number;
    por_pagador: number;
}

interface StatusAggregateRow {
    estado: string;
    n: string;
    total: string;
}

function toNumber(raw: string): number {
    return centsTransformer.from(raw) as number;
}

function statusOf(raw: string): SettlementStatus {
    const match = Object.values(SettlementStatus).find((status) => (status as string) === raw);
    if (match === undefined) throw new Error("unknown settlement status in projection");
    return match;
}

function emptyExpenses(): ExpenseAggregates {
    return { count: 0, totalInCents: 0, byCategory: [], byPayer: [] };
}

export class PostgresHouseholdProjectionRepository
    extends PostgresRepository
    implements IHouseholdProjectionRepository
{
    checkpoint(): Promise<number> {
        return this.guard(async () => {
            const rows: { ultima_seq: string }[] = await this.manager.query(READ_CHECKPOINT, [PROJECTION_NAME]);
            return rows.length === 0 ? 0 : toNumber(rows[0].ultima_seq);
        });
    }

    // El valor se lee tras tener el candado: dos procesos nunca aplican el mismo lote a la vez.
    lockCheckpoint(): Promise<number> {
        return this.guard(async () => {
            await this.manager.query("SELECT pg_advisory_xact_lock($1)", [PROJECTION_LOCK]);
            return this.checkpoint();
        });
    }

    async advanceCheckpoint(sequence: number): Promise<void> {
        await this.guard(() => this.manager.query(ADVANCE_CHECKPOINT, [PROJECTION_NAME, sequence]));
    }

    async upsertExpense(state: ProjectedExpense, sequence: number): Promise<void> {
        await this.guard(() =>
            this.manager.query(UPSERT_EXPENSE, [
                state.id,
                state.groupId,
                state.categoryId,
                state.paidBy,
                state.amountInCents,
                state.date,
                state.deleted,
                sequence,
            ]),
        );
    }

    async upsertSettlement(state: ProjectedSettlement, sequence: number): Promise<void> {
        await this.guard(() =>
            this.manager.query(UPSERT_SETTLEMENT, [
                state.id,
                state.groupId,
                state.fromUserId,
                state.toUserId,
                state.amountInCents,
                state.status,
                state.deleted,
                sequence,
            ]),
        );
    }

    // Una sentencia por tabla de origen: cada sección sale de un único snapshot, así que
    // sum(byCategory) == sum(byPayer) == total en cada lectura.
    summarize(groupId: string, filter: SummaryFilter): Promise<HouseholdSummary> {
        if (!isUuid(groupId)) return Promise.resolve(assembleSummary(emptyExpenses(), []));
        return this.guard(async () => {
            const params: unknown[] = [groupId];
            let where = `"grupo_id" = $1 AND NOT "eliminado"`;
            if (filter.from !== undefined) {
                params.push(filter.from);
                where += ` AND "fecha" >= $${String(params.length)}`;
            }
            if (filter.to !== undefined) {
                params.push(filter.to);
                where += ` AND "fecha" < $${String(params.length)}`;
            }
            const expenseRows: ExpenseAggregateRow[] = await this.manager.query(
                `SELECT "categoria_id", "pagado_por", count(*)::text AS n, COALESCE(sum("monto_centavos"), 0)::text AS total,
                        GROUPING("categoria_id") AS por_categoria, GROUPING("pagado_por") AS por_pagador
                 FROM "proy_gastos" WHERE ${where}
                 GROUP BY GROUPING SETS ((), ("categoria_id"), ("pagado_por"))`,
                params,
            );
            const statusRows: StatusAggregateRow[] = await this.manager.query(
                `SELECT "estado", count(*)::text AS n, COALESCE(sum("monto_centavos"), 0)::text AS total
                 FROM "proy_liquidaciones" WHERE "grupo_id" = $1 AND NOT "eliminado" GROUP BY "estado"`,
                [groupId],
            );

            const expenses = emptyExpenses();
            for (const row of expenseRows) {
                const bucket = { count: toNumber(row.n), totalInCents: toNumber(row.total) };
                if (row.por_categoria === 1 && row.por_pagador === 1) {
                    expenses.count = bucket.count;
                    expenses.totalInCents = bucket.totalInCents;
                } else if (row.por_pagador === 1 && row.categoria_id !== null) {
                    expenses.byCategory.push({ categoryId: row.categoria_id, ...bucket });
                } else if (row.por_categoria === 1 && row.pagado_por !== null) {
                    expenses.byPayer.push({ userId: row.pagado_por, ...bucket });
                }
            }
            const statuses: StatusAggregate[] = statusRows.map((row) => ({
                status: statusOf(row.estado),
                count: toNumber(row.n),
                totalInCents: toNumber(row.total),
            }));
            return assembleSummary(expenses, statuses);
        });
    }

    // Se vacía con la sentencia de borrado y no con TRUNCATE: este toma ACCESS EXCLUSIVE y bloquearía a los lectores.
    async reset(): Promise<void> {
        await this.guard(async () => {
            await this.manager.query(`DELETE FROM "proy_gastos"`);
            await this.manager.query(`DELETE FROM "proy_liquidaciones"`);
            await this.manager.query(`DELETE FROM "proyecciones_checkpoint" WHERE "nombre" = $1`, [PROJECTION_NAME]);
        });
    }
}
