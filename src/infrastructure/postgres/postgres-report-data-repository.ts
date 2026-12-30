import type { MovementType } from "../../domain/enums.js";
import type {
    ExpenseFact,
    IReportDataRepository,
    MovementFact,
    MonthlyMovementFact,
    ReportRange,
    ShareFact,
} from "../../domain/repositories/report-data-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { isUuid } from "./uuid.js";
import { centsTransformer } from "./value-transformers.js";

const EXPENSE_FACTS = `SELECT "id", COALESCE("categoria_propia_id", "categoria_id") AS "categoria_id", "pagado_por", "monto_centavos", "fecha"
FROM "gastos"
WHERE "grupo_id" = $1 AND "eliminado_en" IS NULL AND "fecha" >= $2 AND "fecha" < $3
ORDER BY "fecha"
LIMIT $4`;

const SHARE_FACTS = `SELECT p."gasto_id", p."usuario_id", p."monto_centavos"
FROM "participaciones_gasto" p
JOIN "gastos" g ON g."id" = p."gasto_id"
WHERE g."grupo_id" = $1 AND g."eliminado_en" IS NULL AND p."eliminado_en" IS NULL
  AND g."fecha" >= $2 AND g."fecha" < $3
LIMIT $4`;

const MOVEMENT_FACTS = `SELECT "account_id", COALESCE("categoria_propia_id"::text, "category") AS "category", "amount_cents"
FROM "movements"
WHERE "account_id" = ANY($1::uuid[]) AND "type" = 'EXPENSE' AND NOT "es_prestamo_efectivo" AND "date" >= $2 AND "date" < $3
LIMIT $4`;

const MONTHLY_MOVEMENT_FACTS = `SELECT m."id", m."account_id", m."destination_account_id", m."type",
  COALESCE(m."categoria_propia_id"::text, m."category") AS "category", m."amount_cents",
  m."es_prestamo_efectivo" AS "cash_loan", d."origen" AS "debt_origin"
FROM "movements" m
LEFT JOIN "cobros_deuda_personal" c ON c."id" = m."cobro_deuda_personal_id"
LEFT JOIN "deudas_personales" d ON d."id" = c."deuda_id"
WHERE (m."account_id" = ANY($1::uuid[]) OR m."destination_account_id" = ANY($1::uuid[]))
  AND m."date" >= $2 AND m."date" < $3
ORDER BY m."date", m."seq", m."id"
LIMIT $4`;

interface RawMonthlyMovementFact {
    id: string;
    account_id: string;
    destination_account_id: string | null;
    type: MovementType;
    category: string | null;
    amount_cents: string;
    cash_loan: boolean;
    debt_origin: string | null;
}

interface RawExpenseFact {
    id: string;
    categoria_id: string;
    pagado_por: string;
    monto_centavos: string;
    fecha: Date;
}

interface RawShareFact {
    gasto_id: string;
    usuario_id: string;
    monto_centavos: string;
}

interface RawMovementFact {
    account_id: string;
    category: string | null;
    amount_cents: string;
}

export class PostgresReportDataRepository extends PostgresRepository implements IReportDataRepository {
    expenseFacts(groupId: string, range: ReportRange, limit: number): Promise<ExpenseFact[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows: RawExpenseFact[] = await this.manager.query(EXPENSE_FACTS, [
                groupId,
                range.from,
                range.to,
                limit,
            ]);
            return rows.map((row) => ({
                id: row.id,
                categoryId: row.categoria_id,
                paidBy: row.pagado_por,
                amountInCents: centsTransformer.from(row.monto_centavos) as number,
                date: row.fecha,
            }));
        });
    }

    shareFacts(groupId: string, range: ReportRange, limit: number): Promise<ShareFact[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows: RawShareFact[] = await this.manager.query(SHARE_FACTS, [groupId, range.from, range.to, limit]);
            return rows.map((row) => ({
                expenseId: row.gasto_id,
                userId: row.usuario_id,
                amountInCents: centsTransformer.from(row.monto_centavos) as number,
            }));
        });
    }

    movementFacts(accountIds: readonly string[], range: ReportRange, limit: number): Promise<MovementFact[]> {
        const valid = accountIds.filter(isUuid);
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows: RawMovementFact[] = await this.manager.query(MOVEMENT_FACTS, [
                valid,
                range.from,
                range.to,
                limit,
            ]);
            return rows.map((row) => ({
                accountId: row.account_id,
                category: row.category,
                amountInCents: centsTransformer.from(row.amount_cents) as number,
            }));
        });
    }

    monthlyMovementFacts(
        accountIds: readonly string[],
        range: ReportRange,
        limit: number,
    ): Promise<MonthlyMovementFact[]> {
        const valid = accountIds.filter(isUuid);
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows: RawMonthlyMovementFact[] = await this.manager.query(MONTHLY_MOVEMENT_FACTS, [
                valid,
                range.from,
                range.to,
                limit,
            ]);
            return rows.map((row) => ({
                id: row.id,
                accountId: row.account_id,
                destinationAccountId: row.destination_account_id,
                type: row.type,
                category: row.category,
                amountInCents: centsTransformer.from(row.amount_cents) as number,
                cashLoan: row.cash_loan,
                reimbursementKind:
                    row.debt_origin === null ? null : row.debt_origin === "CASH_LOAN" ? "CASH_LOAN" : "EXPENSE",
            }));
        });
    }
}
