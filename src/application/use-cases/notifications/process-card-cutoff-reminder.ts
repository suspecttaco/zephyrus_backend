import { randomUUID } from "node:crypto";
import { cutOffInfo } from "../../../domain/card-cutoff.js";
import { addDays, civilToIso, parseCivilIso } from "../../../domain/civil-date.js";
import { Notification } from "../../../domain/entities/notification.js";
import { AccountType } from "../../../domain/enums.js";
import { isUuid } from "../../../domain/identifiers.js";
import { cardCutOffMessage } from "../../../domain/notification-message.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { IUserPreferencesRepository } from "../../../domain/repositories/user-preferences-repository.js";
import { todayIn } from "../../business-date.js";
import { installmentsPendingForCutOff } from "../../installments-due.js";
import { ack, nack } from "../../job-queue.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { JobHandler } from "../../job-queue.js";

export interface CardCutoffReminderDeps {
    accounts: IAccountRepository;
    notifications: INotificationRepository;
    purchases: IInstallmentPurchaseRepository;
    now?: () => Date;
    zones: TimeZoneResolver;
    preferences: Pick<IUserPreferencesRepository, "findByUser">;
    ids?: () => string;
}

// El job es una intención y la cuenta es la verdad: se relee y se descarta (ack, sin aviso) lo que ya no aplica. Es
// idempotente por la unicidad (cuenta, fecha, usuario); un fallo de persistencia se propaga y lo reintenta la cola.
export function createCardCutoffReminderHandler(deps: CardCutoffReminderDeps): JobHandler {
    const now = deps.now ?? (() => new Date());
    const ids = deps.ids ?? randomUUID;
    const { zones } = deps;
    return async (job) => {
        const { accountId, cutOffDate } = job.data;
        if (
            typeof accountId !== "string" ||
            !isUuid(accountId) ||
            typeof cutOffDate !== "string" ||
            parseCivilIso(cutOffDate) === null
        ) {
            return nack("invalid payload", { retry: false });
        }
        const account = await deps.accounts.findById(accountId);
        if (account?.type !== AccountType.CREDIT || account.cutOffDay === null) return ack();
        const instant = now();
        const today = todayIn(instant, await zones.forUser(account.userId));
        const info = cutOffInfo(account.cutOffDay, today);
        if (info.nextCutOffDate !== cutOffDate) return ack();
        const reminders = (await deps.preferences.findByUser(account.userId)).reminderSettings();
        if (!reminders.cardCutOffReminders || info.daysUntilCutOff > reminders.reminderLeadDays) return ack();
        const cutOff = parseCivilIso(cutOffDate);
        const due = installmentsPendingForCutOff(
            {
                cutOffDay: account.cutOffDay,
                cutOffDayPurchaseCycle: account.cutOffDayPurchaseCycle,
                paymentDueDays: account.paymentDueDays,
            },
            await deps.purchases.findByAccount(account.id),
            today,
        );
        const statement = account.currentBalance.amountInCents + due;
        if (statement <= 0) return ack();
        const paymentDueDate =
            cutOff !== null && account.paymentDueDays !== null
                ? civilToIso(addDays(cutOff, account.paymentDueDays))
                : null;
        await deps.notifications.createMany([
            Notification.createCardCutOffReminder({
                id: ids(),
                userId: account.userId,
                accountId: account.id,
                cutOffDate,
                amountInCents: statement,
                message: cardCutOffMessage({
                    accountName: account.name,
                    cutOffDate,
                    daysUntilCutOff: info.daysUntilCutOff,
                    balanceInCents: account.currentBalance.amountInCents,
                    installmentsInCents: due,
                    paymentDueDays: account.paymentDueDays,
                    paymentDueDate,
                }),
                createdAt: instant,
            }),
        ]);
        return ack();
    };
}
