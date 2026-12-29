import { MemoryLoginAttemptStore } from "./application/memory-login-attempt-store.js";
import { createChargeInstallment } from "./application/installment-charge-wiring.js";
import { deriveAccountCodeKey } from "./domain/account-code.js";
import { loadJwtConfig } from "./infrastructure/security/jwt-config.js";
import { registerJobHandlers } from "./application/register-job-handlers.js";
import { PreferencesTimeZoneResolver } from "./application/time-zone-resolver.js";
import { createAccountEmailRuntime } from "./infrastructure/mail/account-email-runtime.js";
import { loadMailConfig } from "./infrastructure/mail/mail-config.js";
import { createMailMonitor } from "./infrastructure/mail/mail-monitor.js";
import { loadNotificationConfig } from "./infrastructure/notifications/notification-config.js";
import {
    composeBackground,
    createNotificationBackground,
} from "./infrastructure/notifications/notification-runtime.js";
import { runWorkerOrExit } from "./infrastructure/queue/worker-process.js";

runWorkerOrExit({
    loadConfig: (env) => {
        const mail = loadMailConfig(env);
        // El secreto solo hace falta para los códigos, que no existen sin envío de correo.
        const changeCodeKey =
            mail.driver === "none" ? undefined : deriveAccountCodeKey(loadJwtConfig(env).secret.bytes());
        return { notifications: loadNotificationConfig(env), mail, changeCodeKey };
    },
    bootstrap: ({ persistence, queue, queueConfig, config }) => {
        const accountEmail = createAccountEmailRuntime({
            config: config.mail,
            attempts: new MemoryLoginAttemptStore(),
            users: persistence.userRepository,
            accountTokens: persistence.accountTokenRepository,
            codeKey: config.changeCodeKey,
        });
        const zones = new PreferencesTimeZoneResolver(persistence.userPreferencesRepository);
        return {
            register: (worker) => {
                registerJobHandlers(worker, {
                    history: persistence.settlementHistoryRepository,
                    settlements: persistence.settlementRepository,
                    notifications: persistence.notificationRepository,
                    users: persistence.userRepository,
                    accounts: persistence.accountRepository,
                    purchases: persistence.installmentPurchaseRepository,
                    zones,
                    accountEmail: accountEmail.handler,
                    preferences: persistence.userPreferencesRepository,
                    paymentReminders: {
                        users: persistence.userRepository,
                        accounts: persistence.accountRepository,
                        movements: persistence.movementRepository,
                        purchases: persistence.installmentPurchaseRepository,
                        recurringPayments: persistence.recurringPaymentRepository,
                        notifications: persistence.notificationRepository,
                        preferences: persistence.userPreferencesRepository,
                        personalDebts: persistence.personalDebtRepository,
                        contacts: persistence.contactRepository,
                        householdDebts: persistence.householdDebtRepository,
                        memberships: persistence.groupMembershipRepository,
                        groups: persistence.groupRepository,
                        unitOfWork: persistence.unitOfWork,
                        zones,
                    },
                    charge: createChargeInstallment({
                        purchases: persistence.installmentPurchaseRepository,
                        movements: persistence.movementRepository,
                        accounts: persistence.accountRepository,
                        events: persistence.eventRepository,
                        auditLogs: persistence.auditLogRepository,
                        unitOfWork: persistence.unitOfWork,
                        debts: persistence.personalDebtRepository,
                        zones,
                    }),
                });
            },
            background: composeBackground([
                createNotificationBackground({
                    config: config.notifications,
                    queue,
                    notifications: persistence.notificationRepository,
                    accounts: persistence.accountRepository,
                    purchases: persistence.installmentPurchaseRepository,
                    users: persistence.userRepository,
                    preferences: persistence.userPreferencesRepository,
                    enqueueTimeoutMs: queueConfig.enqueueTimeoutMs,
                    unitOfWork: persistence.unitOfWork,
                    zones,
                }).background,
                createMailMonitor(accountEmail.mailer),
            ]),
        };
    },
});
