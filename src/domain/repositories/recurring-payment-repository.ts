import type { CivilDate } from "../civil-date.js";
import type { Movement } from "../entities/movement.js";
import type { RecurringPayment } from "../entities/recurring-payment.js";
import type { MovementCategory, RecurringFrequency } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type RecurringPaymentSortField = "name" | "amountInCents" | "createdAt" | "id";

export interface RecurringPaymentSearchQuery extends PageQuery, SortQuery<RecurringPaymentSortField> {
    userId: string;
    accountId?: string;
    frequency?: RecurringFrequency;
    category?: MovementCategory;
}

export interface ConfirmedOccurrence {
    paymentId: string;
    occurrenceDate: CivilDate;
    movement: Movement;
}

export interface IRecurringPaymentRepository {
    findById(id: string): Promise<RecurringPayment | null>;
    // Bloquea la fila hasta confirmar la unidad de trabajo: confirmar y editar o borrar el pago se serializan.
    findByIdForUpdate(id: string): Promise<RecurringPayment | null>;
    search(query: RecurringPaymentSearchQuery): Promise<Page<RecurringPayment>>;
    // Acotado por el límite de pagos por usuario.
    findAllByUser(userId: string): Promise<RecurringPayment[]>;
    countByUser(userId: string): Promise<number>;
    existsByAccount(accountId: string): Promise<boolean>;
    // Movimientos vinculados con ocurrencia en [from, toExclusive).
    findConfirmedOccurrences(
        paymentIds: readonly string[],
        from: CivilDate,
        toExclusive: CivilDate,
    ): Promise<ConfirmedOccurrence[]>;
    save(payment: RecurringPayment): Promise<void>;
    // Desvincula los movimientos creados por confirmaciones antes de borrar.
    delete(id: string): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
    // Serializa las altas de un dueño hasta confirmar la unidad de trabajo, para que el tope no se evalúe sobre datos viejos.
    lockOwner(userId: string): Promise<void>;
}
