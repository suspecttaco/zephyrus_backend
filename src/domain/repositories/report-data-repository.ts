import type { MovementCategory, MovementType } from "../enums.js";

export interface ReportRange {
    from: Date;
    to: Date;
}

export interface ExpenseFact {
    id: string;
    categoryId: string;
    paidBy: string;
    amountInCents: number;
    date: Date;
}

export interface ShareFact {
    expenseId: string;
    userId: string;
    amountInCents: number;
}

export interface MovementFact {
    accountId: string;
    category: string | null;
    amountInCents: number;
}

export interface MonthlyMovementFact {
    id: string;
    accountId: string;
    destinationAccountId: string | null;
    type: MovementType;
    category: MovementCategory | null;
    amountInCents: number;
    cashLoan?: boolean;
    // Solo INCOME de un cobro de deuda personal: de qué tipo de deuda viene.
    reimbursementKind?: "EXPENSE" | "CASH_LOAN" | null;
}

// Lecturas de solo lectura para analítica: sin entidades ni texto libre, sin eliminados, intervalo [from, to) y como
// máximo `limit` filas.
export interface IReportDataRepository {
    expenseFacts(groupId: string, range: ReportRange, limit: number): Promise<ExpenseFact[]>;
    shareFacts(groupId: string, range: ReportRange, limit: number): Promise<ShareFact[]>;
    // Solo EXPENSE (transferencias, ingresos y salidas de préstamos de efectivo fuera) de las cuentas indicadas.
    movementFacts(accountIds: readonly string[], range: ReportRange, limit: number): Promise<MovementFact[]>;
    // Movimientos de cualquier tipo cuya cuenta origen o destino esté en accountIds, ordenados por fecha, seq e id y sin
    // repetir una transferencia entre dos de ellas.
    monthlyMovementFacts(
        accountIds: readonly string[],
        range: ReportRange,
        limit: number,
    ): Promise<MonthlyMovementFact[]>;
}
