import type { HouseholdDebt } from "../entities/household-debt.js";
import type { HouseholdDebtStatus } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type HouseholdDebtSortField = "createdAt" | "amountInCents" | "remainingInCents";

export interface HouseholdDebtViewer {
    userId: string;
    manager: boolean;
}

export interface HouseholdDebtSearchQuery extends PageQuery, SortQuery<HouseholdDebtSortField> {
    groupId: string;
    // Solo devuelve lo que este solicitante puede ver: acreedor, deudor o gestor.
    visibleTo: HouseholdDebtViewer;
    // Relativo a visibleTo.userId.
    role?: "creditor" | "debtor";
    status?: HouseholdDebtStatus;
    debtorId?: string;
    creditorId?: string;
    expenseId?: string;
    from?: Date;
    to?: Date;
}

export interface HouseholdDebtAggregates {
    openInCents: number;
    disputedInCents: number;
}

export interface IHouseholdDebtRepository {
    findById(id: string): Promise<HouseholdDebt | null>;
    findByIdForUpdate(id: string): Promise<HouseholdDebt | null>;
    search(query: HouseholdDebtSearchQuery): Promise<Page<HouseholdDebt>>;
    // Todas las deudas de los gastos dados, de cualquier estado; quien llama filtra por visibilidad.
    findByExpenseIds(expenseIds: readonly string[]): Promise<HouseholdDebt[]>;
    // Lo que una deuda ya reservó de la capacidad del gasto: todo salvo las anuladas.
    sumOpenByExpense(expenseId: string): Promise<number>;
    countOpenByGroup(groupId: string): Promise<number>;
    countOpenByCreditor(groupId: string, creditorUserId: string): Promise<number>;
    // ACTIVE y DISPUTED del hogar donde el usuario es acreedor o deudor.
    findOpenInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]>;
    // ACTIVE, DISPUTED y SETTLED donde el usuario es acreedor o deudor (a diferencia de findOpenInvolving, incluye las saldadas), por creación ascendente y desempate por id.
    findNotCancelledInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]>;
    existsOpenForMember(groupId: string, userId: string): Promise<boolean>;
    existsOpenInGroup(groupId: string): Promise<boolean>;
    existsForUser(userId: string): Promise<boolean>;
    // Cualquier estado y hogar.
    findIdsInvolving(userId: string): Promise<string[]>;
    aggregates(groupId: string): Promise<HouseholdDebtAggregates>;
    findByIdempotencyKey(actorUserId: string, key: string): Promise<HouseholdDebt | null>;
    save(debt: HouseholdDebt): Promise<void>;
}
