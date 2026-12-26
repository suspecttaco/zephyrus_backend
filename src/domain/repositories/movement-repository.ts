import type { Movement } from "../entities/movement.js";
import type { MovementCategory, MovementType } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type MovementSortField = "id" | "date" | "amountInCents" | "createdAt";

// Filtros compartidos por el listado de una cuenta y el de varias; las extensiones se agregan aquí.
export interface MovementListFilter {
    type?: MovementType;
    category?: MovementCategory;
    from?: Date;
    to?: Date;
    // Subcadena literal de la descripción, sin distinguir mayúsculas ni acentos (la ñ sí); ya viene validada por la capa de presentación.
    q?: string;
}

export interface MovementTotals {
    incomeInCents: number;
    expenseInCents: number;
    transferInCents: number;
    incomeCount: number;
    expenseCount: number;
    transferCount: number;
}

export interface MovementSearchQuery extends PageQuery, SortQuery<MovementSortField>, MovementListFilter {}

export interface MovementsByAccountsQuery extends PageQuery, SortQuery<MovementSortField>, MovementListFilter {}

export interface IncomingTransferSearchQuery extends PageQuery, SortQuery<MovementSortField> {
    from?: Date;
    to?: Date;
}

export interface IMovementRepository {
    findById(id: string): Promise<Movement | null>;
    findByAccount(accountId: string): Promise<Movement[]>;
    search(accountId: string, query: MovementSearchQuery): Promise<Page<Movement>>;
    // Una transferencia con ambas cuentas en el alcance se devuelve una sola vez.
    searchByAccounts(accountIds: readonly string[], query: MovementsByAccountsQuery): Promise<Page<Movement>>;
    // Una sola agregación sobre el mismo predicado que searchByAccounts, sin paginar; ids inválidos o vacíos dan ceros.
    totals(accountIds: readonly string[], filter: MovementListFilter): Promise<MovementTotals>;
    // Movimientos con date en [from, toExclusive) de esas cuentas (origen o destino), por date y orden de inserción
    // ascendentes, a lo sumo `limit`.
    findByAccountsInBand(
        accountIds: readonly string[],
        from: Date,
        toExclusive: Date,
        limit: number,
    ): Promise<Movement[]>;
    searchIncomingTransfers(accountId: string, query: IncomingTransferSearchQuery): Promise<Page<Movement>>;
    // INCOME de cada cobro de deuda personal, por id de cobro.
    findIdsByCollectionIds(collectionIds: readonly string[]): Promise<Map<string, string>>;
    // Movimientos que confirman ocurrencias de un pago recurrente.
    findByRecurringPayment(paymentId: string): Promise<Movement[]>;
    // Cargos, adelantos y reembolsos de una compra a plazos, en orden de inserción.
    findByInstallmentPurchase(purchaseId: string): Promise<Movement[]>;
    save(movement: Movement): Promise<void>;
    delete(id: string): Promise<void>;
    // `collections` borra solo los ingresos de cobros, que deben irse antes que los cobros mismos.
    deleteByAccounts(accountIds: readonly string[], scope: "collections" | "all"): Promise<void>;
}
