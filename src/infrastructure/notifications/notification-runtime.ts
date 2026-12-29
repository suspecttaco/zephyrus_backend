import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { INotificationRepository } from "../../domain/repositories/notification-repository.js";
import type { IUserPreferencesRepository } from "../../domain/repositories/user-preferences-repository.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import type { JobQueue } from "../../application/job-queue.js";
import { lineLogger } from "../../application/logging/logger.js";
import type { NotificationConfig } from "../../application/notification-config.js";
import { ScheduleInstallmentCharges } from "../../application/use-cases/installment-purchases/schedule-installment-charges.js";
import { ScheduleCardCutoffReminders } from "../../application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { SchedulePaymentReminders } from "../../application/use-cases/notifications/schedule-payment-reminders.js";
import { NotificationReconciler } from "../../application/use-cases/notifications/notification-reconciler.js";
import { ReconcileNotifications } from "../../application/use-cases/notifications/reconcile-notifications.js";
import type { TimeZoneResolver } from "../../application/time-zone-resolver.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import { describeFailure } from "../describe-failure.js";

export interface NotificationBackgroundInput {
    config: NotificationConfig;
    queue: JobQueue;
    notifications: INotificationRepository;
    accounts: IAccountRepository;
    purchases: IInstallmentPurchaseRepository;
    users: Pick<IUserRepository, "findActiveIds">;
    preferences: Pick<IUserPreferencesRepository, "findReminderSettings">;
    enqueueTimeoutMs: number;
    unitOfWork?: UnitOfWork;
    now?: () => Date;
    zones: TimeZoneResolver;
    log?: (message: string) => void;
}

export interface NotificationBackground {
    start(): void;
    stop(): Promise<void>;
}

// Arranca y detiene los barridos juntos; si uno falla al parar, el otro igual se detiene y se relanza el primer error.
export function composeBackground(parts: readonly NotificationBackground[]): NotificationBackground {
    return {
        start: () => {
            for (const part of parts) part.start();
        },
        stop: async () => {
            const results = await Promise.allSettled(parts.map((part) => part.stop()));
            for (const result of results) {
                if (result.status === "rejected") throw result.reason;
            }
        },
    };
}

// Único punto que conoce el cableado de la recuperación: lo usan server.ts, worker.ts y el comando de CLI.
export function createNotificationBackground(input: NotificationBackgroundInput): {
    reconciler: NotificationReconciler;
    reconcile: ReconcileNotifications;
    cutoffScheduler: NotificationReconciler;
    cutoffs: ScheduleCardCutoffReminders;
    installmentCharges: ScheduleInstallmentCharges;
    paymentReminders: SchedulePaymentReminders;
    background: NotificationBackground;
} {
    const now = input.now ?? (() => new Date());
    const logger = lineLogger(input.log);
    const reconcile = new ReconcileNotifications(
        input.notifications,
        input.queue,
        {
            reconcileGraceSeconds: input.config.reconcileGraceSeconds,
            reconcileWindowHours: input.config.reconcileWindowHours,
            reconcileBatch: input.config.reconcileBatch,
            enqueueTimeoutMs: input.enqueueTimeoutMs,
        },
        (name, error) => {
            logger.warn("notification_enqueue_failed", { sweep: "reconcile", name, reason: describeFailure(error) });
        },
    );
    const reconciler = new NotificationReconciler({
        run: ({ stopping }) => reconcile.execute({ now: now(), shouldStop: stopping }),
        intervalMs: input.config.reconcileIntervalMs,
        log: input.log,
    });
    const cutoffs = new ScheduleCardCutoffReminders(
        input.accounts,
        input.queue,
        {
            batch: input.config.cutoffScanBatch,
            enqueueTimeoutMs: input.enqueueTimeoutMs,
        },
        input.preferences,
        (name, error) => {
            logger.warn("notification_enqueue_failed", { sweep: "cutoffs", name, reason: describeFailure(error) });
        },
        input.zones,
    );
    const cutoffScheduler = new NotificationReconciler({
        run: ({ stopping }) => cutoffs.execute({ now: now(), shouldStop: stopping }),
        intervalMs: input.config.cutoffScanIntervalMs,
        log: input.log,
        label: "cutoffs",
    });
    const installmentCharges = new ScheduleInstallmentCharges(
        input.purchases,
        input.accounts,
        input.queue,
        { batch: input.config.installmentChargeScanBatch, enqueueTimeoutMs: input.enqueueTimeoutMs },
        (name, error) => {
            logger.warn("notification_enqueue_failed", {
                sweep: "installment-charges",
                name,
                reason: describeFailure(error),
            });
        },
        input.unitOfWork,
        input.zones,
    );
    const installmentChargeScheduler = new NotificationReconciler({
        run: ({ stopping }) => installmentCharges.execute({ now: now(), shouldStop: stopping }),
        intervalMs: input.config.installmentChargeScanIntervalMs,
        log: input.log,
        label: "installment-charges",
    });
    const paymentReminders = new SchedulePaymentReminders(
        input.users,
        input.queue,
        { batch: input.config.cutoffScanBatch, enqueueTimeoutMs: input.enqueueTimeoutMs },
        (name, error) => {
            logger.warn("notification_enqueue_failed", {
                sweep: "payment-reminders",
                name,
                reason: describeFailure(error),
            });
        },
    );
    const paymentReminderScheduler = new NotificationReconciler({
        run: ({ stopping }) => paymentReminders.execute({ now: now(), shouldStop: stopping }),
        intervalMs: input.config.cutoffScanIntervalMs,
        log: input.log,
        label: "payment-reminders",
    });
    return {
        reconciler,
        reconcile,
        cutoffScheduler,
        cutoffs,
        installmentCharges,
        paymentReminders,
        background: composeBackground([
            reconciler,
            cutoffScheduler,
            installmentChargeScheduler,
            paymentReminderScheduler,
        ]),
    };
}
