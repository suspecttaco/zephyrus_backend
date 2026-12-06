import { createChargeInstallment } from "./application/installment-charge-wiring.js";
import { registerJobHandlers } from "./application/register-job-handlers.js";
import { loadNotificationConfig } from "./infrastructure/notifications/notification-config.js";
import { createNotificationBackground } from "./infrastructure/notifications/notification-runtime.js";
import { runWorkerOrExit } from "./infrastructure/queue/worker-process.js";

runWorkerOrExit({
    loadConfig: loadNotificationConfig,
    bootstrap: ({ persistence, queue, queueConfig, config }) => ({
        register: (worker) => {
            registerJobHandlers(worker, {
                history: persistence.settlementHistoryRepository,
                settlements: persistence.settlementRepository,
                notifications: persistence.notificationRepository,
                accounts: persistence.accountRepository,
                purchases: persistence.installmentPurchaseRepository,
                charge: createChargeInstallment({
                    purchases: persistence.installmentPurchaseRepository,
                    movements: persistence.movementRepository,
                    accounts: persistence.accountRepository,
                    events: persistence.eventRepository,
                    auditLogs: persistence.auditLogRepository,
                    unitOfWork: persistence.unitOfWork,
                    debts: persistence.personalDebtRepository,
                }),
            });
        },
        background: createNotificationBackground({
            config,
            queue,
            notifications: persistence.notificationRepository,
            accounts: persistence.accountRepository,
            purchases: persistence.installmentPurchaseRepository,
            enqueueTimeoutMs: queueConfig.enqueueTimeoutMs,
            unitOfWork: persistence.unitOfWork,
        }).background,
    }),
});
