import type { InstallmentPurchase } from "../entities/installment-purchase.js";
import type { CivilDate } from "../civil-date.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type InstallmentPurchaseSortField =
    "id" | "createdAt" | "startDate" | "totalAmountInCents" | "monthlyPaymentInCents";

export interface InstallmentPurchaseSearchQuery extends PageQuery, SortQuery<InstallmentPurchaseSortField> {
    accountId: string;
    active?: boolean;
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
    search(query: InstallmentPurchaseSearchQuery): Promise<Page<InstallmentPurchase>>;
    save(purchase: InstallmentPurchase): Promise<void>;
}
