import type { JobData } from "../../src/application/job-queue.js";
import { PAYMENT_REMINDER_JOB } from "../../src/application/payment-reminder-job.js";
import {
    createPaymentReminderHandler,
    type PaymentReminderDeps,
} from "../../src/application/use-cases/notifications/process-payment-reminders.js";
import { PreferencesTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";

export function reminderDeps(
    repos: ContractRepositories,
    overrides: Partial<PaymentReminderDeps> = {},
): PaymentReminderDeps {
    return {
        users: repos.userRepository,
        accounts: repos.accountRepository,
        movements: repos.movementRepository,
        purchases: repos.installmentPurchaseRepository,
        recurringPayments: repos.recurringPaymentRepository,
        notifications: repos.notificationRepository,
        preferences: repos.userPreferencesRepository,
        personalDebts: repos.personalDebtRepository,
        contacts: repos.contactRepository,
        householdDebts: repos.householdDebtRepository,
        memberships: repos.groupMembershipRepository,
        groups: repos.groupRepository,
        zones: new PreferencesTimeZoneResolver(repos.userPreferencesRepository),
        unitOfWork: repos.unitOfWork,
        ...overrides,
    };
}

export const remindUser = (deps: PaymentReminderDeps, data: JobData, attempt = 1) =>
    createPaymentReminderHandler(deps)({
        id: "job",
        name: PAYMENT_REMINDER_JOB,
        data,
        attempt,
        maxAttempts: 3,
        enqueuedAt: new Date(),
    });
