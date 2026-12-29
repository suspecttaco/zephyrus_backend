import type { IAccountRepository } from "../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../domain/repositories/installment-purchase-repository.js";
import type { INotificationRepository } from "../domain/repositories/notification-repository.js";
import type { ISettlementHistoryRepository } from "../domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../domain/repositories/settlement-repository.js";
import type { IUserPreferencesRepository } from "../domain/repositories/user-preferences-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import { ACCOUNT_EMAIL_JOB } from "./account-email.js";
import { createAccountEmailHandler } from "./use-cases/account-recovery/send-account-email.js";
import type { AccountEmailHandlerDependencies } from "./use-cases/account-recovery/send-account-email.js";
import { CARD_CUTOFF_JOB } from "./card-cutoff-job.js";
import { INSTALLMENT_CHARGE_JOB } from "./installment-charge-job.js";
import { PAYMENT_REMINDER_JOB } from "./payment-reminder-job.js";
import type { TimeZoneResolver } from "./time-zone-resolver.js";
import type { JobWorker } from "./job-queue.js";
import { NOTIFICATION_JOB } from "./settlement-observers/queue-notification-observer.js";
import { createInstallmentChargeHandler } from "./use-cases/installment-purchases/process-installment-charge.js";
import type { ChargeInstallment } from "./use-cases/installment-purchases/charge-installment.js";
import { createCardCutoffReminderHandler } from "./use-cases/notifications/process-card-cutoff-reminder.js";
import { createPaymentReminderHandler } from "./use-cases/notifications/process-payment-reminders.js";
import type { PaymentReminderDeps } from "./use-cases/notifications/process-payment-reminders.js";
import { createSettlementNotificationHandler } from "./use-cases/notifications/process-settlement-notification.js";

export interface JobHandlerDeps {
    history: ISettlementHistoryRepository;
    settlements: ISettlementRepository;
    notifications: INotificationRepository;
    users: Pick<IUserRepository, "findByIds">;
    accounts: IAccountRepository;
    purchases: IInstallmentPurchaseRepository;
    charge: Pick<ChargeInstallment, "execute">;
    now?: () => Date;
    zones: TimeZoneResolver;
    accountEmail?: AccountEmailHandlerDependencies;
    preferences: Pick<IUserPreferencesRepository, "findByUser">;
    paymentReminders?: PaymentReminderDeps;
}

export function registerJobHandlers(worker: JobWorker, deps: JobHandlerDeps): void {
    worker.register(NOTIFICATION_JOB, createSettlementNotificationHandler(deps));
    worker.register(CARD_CUTOFF_JOB, createCardCutoffReminderHandler(deps));
    worker.register(INSTALLMENT_CHARGE_JOB, createInstallmentChargeHandler({ charge: deps.charge, now: deps.now }));
    if (deps.paymentReminders) {
        worker.register(PAYMENT_REMINDER_JOB, createPaymentReminderHandler(deps.paymentReminders));
    }
    if (deps.accountEmail) worker.register(ACCOUNT_EMAIL_JOB, createAccountEmailHandler(deps.accountEmail));
}
