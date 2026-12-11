import { addDays, type CivilDate } from "../../../domain/civil-date.js";
import type { RecurringPayment } from "../../../domain/entities/recurring-payment.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { compareCivil, nextOccurrenceOnOrAfter } from "../../../domain/recurring-schedule.js";

export const MAX_RECURRING_PAYMENTS_PER_USER = 100;

// La próxima ocurrencia nunca queda a más de un año de hoy (el calendario anual es el más espaciado).
const LOOKAHEAD_DAYS = 400;

export interface RecurringPaymentView {
    payment: RecurringPayment;
    nextDueDate: CivilDate;
}

// Un pago ajeno y uno inexistente son indistinguibles para quien pregunta.
export async function requireOwnedRecurringPayment(
    repository: Pick<IRecurringPaymentRepository, "findById">,
    paymentId: string,
    ownerUserId: string,
): Promise<RecurringPayment> {
    const payment = await repository.findById(paymentId);
    if (payment?.userId !== ownerUserId.toLowerCase()) throw new NotFoundError("recurring payment not found");
    return payment;
}

export async function assertCapacity(
    repository: Pick<IRecurringPaymentRepository, "countByUser">,
    userId: string,
): Promise<void> {
    if ((await repository.countByUser(userId)) >= MAX_RECURRING_PAYMENTS_PER_USER) {
        throw new BusinessConflictError("the limit of 100 recurring payments was reached");
    }
}

// Primera ocurrencia desde hoy que todavía no se confirmó: confirmar la próxima la deja atrás.
export async function withNextDueDates(
    repository: Pick<IRecurringPaymentRepository, "findConfirmedOccurrences">,
    payments: readonly RecurringPayment[],
    today: CivilDate,
): Promise<RecurringPaymentView[]> {
    if (payments.length === 0) return [];
    const confirmed = await repository.findConfirmedOccurrences(
        payments.map((payment) => payment.id),
        today,
        addDays(today, LOOKAHEAD_DAYS),
    );
    const isConfirmed = (paymentId: string, date: CivilDate): boolean =>
        confirmed.some((entry) => entry.paymentId === paymentId && compareCivil(entry.occurrenceDate, date) === 0);
    return payments.map((payment) => {
        let due = nextOccurrenceOnOrAfter(payment.schedule, today);
        while (isConfirmed(payment.id, due)) due = nextOccurrenceOnOrAfter(payment.schedule, addDays(due, 1));
        return { payment, nextDueDate: due };
    });
}
