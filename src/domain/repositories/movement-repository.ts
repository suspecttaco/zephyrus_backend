import type { Movement } from "../entities/movement.js";
import type { MovementCategory, MovementType } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type MovementSortField = "id" | "date" | "amountInCents" | "createdAt";

export interface MovementSearchQuery extends PageQuery, SortQuery<MovementSortField> {
    type?: MovementType;
    category?: MovementCategory;
    from?: Date;
    to?: Date;
}

export interface IncomingTransferSearchQuery extends PageQuery, SortQuery<MovementSortField> {
    from?: Date;
    to?: Date;
}

export interface IMovementRepository {
    findById(id: string): Promise<Movement | null>;
    findByAccount(accountId: string): Promise<Movement[]>;
    search(accountId: string, query: MovementSearchQuery): Promise<Page<Movement>>;
    searchIncomingTransfers(accountId: string, query: IncomingTransferSearchQuery): Promise<Page<Movement>>;
    // INCOME de cada cobro de deuda personal, por id de cobro.
    findIdsByCollectionIds(collectionIds: readonly string[]): Promise<Map<string, string>>;
    // Movimientos que confirman ocurrencias de un pago recurrente.
    findByRecurringPayment(paymentId: string): Promise<Movement[]>;
    save(movement: Movement): Promise<void>;
    delete(id: string): Promise<void>;
}
