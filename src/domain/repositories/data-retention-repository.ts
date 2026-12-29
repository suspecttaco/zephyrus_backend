export const STORED_RETENTION_CATEGORIES = [
    "sessions",
    "account_tokens",
    "expense_requests",
    "household_invitations",
] as const;

export type StoredRetentionCategory = (typeof STORED_RETENTION_CATEGORIES)[number];

export interface TableSize {
    table: string;
    bytes: number;
}

export interface StorageSize {
    databaseBytes: number;
    tables: TableSize[];
}

// Único camino de borrado por antigüedad, solo para datos técnicos. Cada categoría fija su propia condición: quien llama solo elige el corte
// (estrictamente anterior a `before`) y el tamaño del lote.
export interface IDataRetentionRepository {
    count(category: StoredRetentionCategory, before: Date): Promise<number>;
    delete(category: StoredRetentionCategory, before: Date, limit: number): Promise<number>;
    // null cuando el almacén no mide su tamaño.
    size(): Promise<StorageSize | null>;
}
