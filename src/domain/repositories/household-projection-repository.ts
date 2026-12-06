import type { SettlementStatus } from "../enums.js";

export interface ProjectedExpense {
    id: string;
    groupId: string;
    categoryId: string;
    paidBy: string;
    amountInCents: number;
    date: Date;
    deleted: boolean;
}

export interface ProjectedSettlement {
    id: string;
    groupId: string;
    fromUserId: string;
    toUserId: string;
    amountInCents: number;
    status: SettlementStatus;
    deleted: boolean;
}

// from <= date < to; solo acota los gastos.
export interface SummaryFilter {
    from?: Date;
    to?: Date;
}

export interface HouseholdSummary {
    expenses: {
        count: number;
        totalInCents: number;
        byCategory: { categoryId: string; count: number; totalInCents: number }[];
        byPayer: { userId: string; count: number; totalInCents: number }[];
    };
    settlements: {
        pendingCount: number;
        pendingInCents: number;
        byStatus: { status: SettlementStatus; count: number; totalInCents: number }[];
    };
}

// Modelo de lectura derivado y desechable: sin acceso al modelo de escritura ni a texto libre.
export interface IHouseholdProjectionRepository {
    // Lectura sin exclusión; 0 si aún no existe.
    checkpoint(): Promise<number>;
    // Toma la exclusión hasta el commit de la unidad de trabajo y devuelve el valor vigente tras tenerla.
    lockCheckpoint(): Promise<number>;
    // Solo hacia adelante: un valor menor o igual al vigente no hace nada.
    advanceCheckpoint(sequence: number): Promise<void>;
    // No-op si `sequence` no supera la última aplicada a esa fila.
    upsertExpense(state: ProjectedExpense, sequence: number): Promise<void>;
    upsertSettlement(state: ProjectedSettlement, sequence: number): Promise<void>;
    summarize(groupId: string, filter: SummaryFilter): Promise<HouseholdSummary>;
    reset(): Promise<void>;
}
