import type { InstallmentPurchase } from "../entities/installment-purchase.js";
import type { CivilDate } from "../civil-date.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type InstallmentPurchaseSortField =
    "id" | "createdAt" | "startDate" | "totalAmountInCents" | "monthlyPaymentInCents" | "nextChargeDate";

export interface InstallmentPurchaseSearchQuery extends PageQuery, SortQuery<InstallmentPurchaseSortField> {
    accountIds: readonly string[];
    active?: boolean;
}

export interface InstallmentPurchaseCount {
    accountId: string;
    active: boolean;
    count: number;
}

export interface DueChargeQuery {
    today: CivilDate;
    afterId: string | null;
    limit: number;
    includeUnscheduled?: boolean;
}

export interface IInstallmentPurchaseRepository {
    findById(id: string): Promise<InstallmentPurchase | null>;
    // Orden de bloqueo fijo: compra y después su cuenta; así pagos, adelantos y cancelaciones de una misma compra se
    // serializan en la compra y nunca se esperan en cruz.
    findByIdForUpdate(id: string): Promise<InstallmentPurchase | null>;
    findByAccount(accountId: string): Promise<InstallmentPurchase[]>;
    // Solo compras activas, en una lectura para varias cuentas; orden por cuenta, alta e id.
    findActiveByAccounts(accountIds: readonly string[]): Promise<InstallmentPurchase[]>;
    // Activas con nextChargeDate <= today, por id ascendente para paginar con cursor; si includeUnscheduled, también las
    // activas de datos previos sin calendario (el barrido las inicializa una sola vez).
    findDueForCharge(query: DueChargeQuery): Promise<InstallmentPurchase[]>;
    // A lo sumo dos filas por cuenta (vigentes y terminadas); las cuentas sin compras no aparecen.
    countByAccounts(accountIds: readonly string[]): Promise<InstallmentPurchaseCount[]>;
    // Compras activas de esas cuentas con la categoría: impiden archivarla.
    countActiveByCategory(accountIds: readonly string[], category: string): Promise<number>;
    search(query: InstallmentPurchaseSearchQuery): Promise<Page<InstallmentPurchase>>;
    save(purchase: InstallmentPurchase): Promise<void>;
    deleteByAccounts(accountIds: readonly string[]): Promise<void>;
}
