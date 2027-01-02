import type { DebtCollection } from "../entities/debt-collection.js";
import type { Page, PageQuery } from "./pagination.js";

export interface DebtCollectionSearchQuery extends PageQuery {
    debtId: string;
}

export interface IDebtCollectionRepository {
    findById(id: string): Promise<DebtCollection | null>;
    findByIds(ids: readonly string[]): Promise<DebtCollection[]>;
    // Más recientes primero, desempate por id.
    search(query: DebtCollectionSearchQuery): Promise<Page<DebtCollection>>;
    countByDebt(debtId: string): Promise<number>;
    findByIdempotencyKey(debtId: string, key: string): Promise<DebtCollection | null>;
    // Cobros de un mismo lote: comparten clave en deudas distintas.
    findByDebtsAndKey(debtIds: readonly string[], key: string): Promise<DebtCollection[]>;
    save(collection: DebtCollection): Promise<void>;
    deleteByDebts(debtIds: readonly string[]): Promise<void>;
}
