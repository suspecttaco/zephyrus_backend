import { addDays, type CivilDate } from "../../../domain/civil-date.js";
import type { RecurringPayment } from "../../../domain/entities/recurring-payment.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { compareCivil, nextOccurrenceOnOrAfter } from "../../../domain/recurring-schedule.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export const MAX_RECURRING_PAYMENTS_PER_USER = DEFAULT_RESOURCE_LIMITS.recurring_payments;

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
    limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
): Promise<void> {
    assertWithinLimit("recurring_payments", await repository.countByUser(userId), limits);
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
