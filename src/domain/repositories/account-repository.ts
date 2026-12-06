import type { Account } from "../entities/account.js";

export interface CutOffAccountBatchQuery {
    afterId: string | null;
    limit: number;
}

export const MAX_CUTOFF_BATCH = 1000;

export function assertCutOffBatchQuery(query: CutOffAccountBatchQuery, isValidId: (id: string) => boolean): void {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > MAX_CUTOFF_BATCH) {
        throw new RangeError(`limit must be an integer between 1 and ${String(MAX_CUTOFF_BATCH)}`);
    }
    if (query.afterId !== null && !isValidId(query.afterId)) throw new RangeError("afterId must be a UUID");
}

export interface IAccountRepository {
    findById(id: string): Promise<Account | null>;
    findByUser(userId: string): Promise<Account[]>;
    // Existentes, ascendentes por id y bloqueadas en ese orden: un orden único evita interbloqueos entre transacciones.
    findForUpdate(ids: readonly string[]): Promise<Account[]>;
    // Tarjetas con corte de todos los usuarios, ascendentes por id y sin bloqueo: es lectura de un barrido interno.
    findCreditWithCutOff(query: CutOffAccountBatchQuery): Promise<Account[]>;
    save(account: Account): Promise<void>;
    delete(id: string): Promise<void>;
}
