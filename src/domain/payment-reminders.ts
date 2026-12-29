import { civilToIso, daysBetween, type CivilDate } from "./civil-date.js";
import type { HouseholdDebt } from "./entities/household-debt.js";
import type { InstallmentPurchase } from "./entities/installment-purchase.js";
import type { ReminderSource } from "./entities/notification.js";
import type { PersonalDebt } from "./entities/personal-debt.js";
import { NotificationType, type ReminderNotificationType } from "./enums.js";
import { reminderMessage } from "./notification-message.js";

export interface ReminderCandidate extends ReminderSource {
    type: ReminderNotificationType;
    dueDate: string;
    amountInCents: number;
    message: string;
}

export interface ReminderWindow {
    today: CivilDate;
    leadDays: number;
}

export function isWithinLead(today: CivilDate, date: CivilDate, leadDays: number): boolean {
    const days = daysBetween(today, date);
    return days >= 0 && days <= leadDays;
}

function candidate(
    window: ReminderWindow,
    type: ReminderNotificationType,
    source: ReminderSource,
    payment: { name: string; amountInCents: number; dueDate: CivilDate },
): ReminderCandidate | null {
    const { name, amountInCents, dueDate } = payment;
    if (amountInCents <= 0 || !isWithinLead(window.today, dueDate, window.leadDays)) return null;
    const iso = civilToIso(dueDate);
    const daysUntilDue = daysBetween(window.today, dueDate);
    return {
        ...source,
        type,
        dueDate: iso,
        amountInCents,
        message: reminderMessage(type, { name, amountInCents, dueDate: iso, daysUntilDue }),
    };
}

export function cardPaymentReminder(
    window: ReminderWindow,
    card: { id: string; name: string },
    statement: { dueDate: CivilDate; payableInCents: number },
): ReminderCandidate | null {
    return candidate(
        window,
        NotificationType.CARD_PAYMENT_REMINDER,
        { accountId: card.id },
        { name: card.name, amountInCents: statement.payableInCents, dueDate: statement.dueDate },
    );
}

// Un aviso por tarjeta y fecha de cargo, con la suma de las mensualidades de esa fecha.
export function installmentChargeReminders(
    window: ReminderWindow,
    card: { id: string; name: string },
    purchases: readonly InstallmentPurchase[],
): ReminderCandidate[] {
    const byDate = new Map<string, { dueDate: CivilDate; amountInCents: number }>();
    for (const purchase of purchases) {
        const dueDate = purchase.nextChargeDate;
        if (!purchase.isActive || purchase.accountId !== card.id || dueDate === null) continue;
        const key = civilToIso(dueDate);
        const total = (byDate.get(key)?.amountInCents ?? 0) + purchase.nextChargeAmount.amountInCents;
        byDate.set(key, { dueDate, amountInCents: total });
    }
    return [...byDate.values()].flatMap(
        (charge) =>
            candidate(
                window,
                NotificationType.INSTALLMENT_CHARGE_REMINDER,
                { accountId: card.id },
                { name: card.name, ...charge },
            ) ?? [],
    );
}

export function recurringPaymentReminder(
    window: ReminderWindow,
    payment: { id: string; name: string; accountId: string; amountInCents: number },
    nextDueDate: CivilDate,
): ReminderCandidate | null {
    return candidate(
        window,
        NotificationType.RECURRING_PAYMENT_REMINDER,
        { recurringPaymentId: payment.id, accountId: payment.accountId },
        { name: payment.name, amountInCents: payment.amountInCents, dueDate: nextDueDate },
    );
}

// Lo exigible hoy; si aún no hay nada exigible (cuotas sin cargar), el saldo que vence.
export function personalDebtReminder(
    window: ReminderWindow,
    debt: PersonalDebt,
    contactName: string,
): ReminderCandidate | null {
    if (!debt.isActive || debt.dueDate === null) return null;
    return candidate(
        window,
        NotificationType.DEBT_COLLECTION_REMINDER,
        { personalDebtId: debt.id },
        { name: contactName, amountInCents: debt.dueNowInCents || debt.remainingInCents, dueDate: debt.dueDate },
    );
}

export function householdDebtReminder(
    window: ReminderWindow,
    debt: HouseholdDebt,
    userId: string,
    counterpartName: string,
): ReminderCandidate | null {
    if (!debt.isActive || debt.dueDate === null) return null;
    const type =
        debt.debtorUserId === userId.toLowerCase()
            ? NotificationType.DEBT_PAYMENT_REMINDER
            : NotificationType.DEBT_COLLECTION_REMINDER;
    return candidate(
        window,
        type,
        { householdDebtId: debt.id, groupId: debt.groupId },
        { name: counterpartName, amountInCents: debt.remainingInCents, dueDate: debt.dueDate },
    );
}
