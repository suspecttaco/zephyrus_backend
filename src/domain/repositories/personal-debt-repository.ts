import type { PersonalDebt } from "../entities/personal-debt.js";
import type { PersonalDebtStatus } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type PersonalDebtSortField = "createdAt" | "date" | "amountInCents" | "remainingInCents";

export interface PersonalDebtSearchQuery extends PageQuery, SortQuery<PersonalDebtSortField> {
    creditorUserId: string;
    status?: PersonalDebtStatus;
    contactId?: string;
    accountId?: string;
    from?: Date;
    to?: Date;
}

export interface IPersonalDebtRepository {
    findById(id: string): Promise<PersonalDebt | null>;
    findByIdForUpdate(id: string): Promise<PersonalDebt | null>;
    search(query: PersonalDebtSearchQuery): Promise<Page<PersonalDebt>>;
    findByMovementIds(movementIds: readonly string[]): Promise<PersonalDebt[]>;
    // Por id ascendente: el orden fijo de bloqueo entre deudas de una misma compra.
    findByPurchaseForUpdate(purchaseId: string): Promise<PersonalDebt[]>;
    findByPurchase(purchaseId: string): Promise<PersonalDebt[]>;
    sumOpenByMovement(movementId: string): Promise<number>;
    sumOpenByPurchase(purchaseId: string): Promise<number>;
    findOpenByPurchaseAndContact(purchaseId: string, contactId: string): Promise<PersonalDebt | null>;
    countOpenByCreditor(creditorUserId: string): Promise<number>;
    // Serializa altas y cobros de un acreedor hasta confirmar la unidad de trabajo.
    lockCreditor(creditorUserId: string): Promise<void>;
    // Todas las ACTIVE del acreedor: el límite de 500 las acota y los resúmenes se calculan sobre ellas.
    findActiveByCreditor(creditorUserId: string): Promise<PersonalDebt[]>;
    hasOpenForContact(contactId: string): Promise<boolean>;
    hasAnyForContact(contactId: string): Promise<boolean>;
    existsAsCreditor(userId: string): Promise<boolean>;
    findByIdempotencyKey(creditorUserId: string, key: string): Promise<PersonalDebt | null>;
    save(debt: PersonalDebt): Promise<void>;
    findIdsByCreditor(creditorUserId: string): Promise<string[]>;
    deleteByCreditor(creditorUserId: string): Promise<void>;
}
