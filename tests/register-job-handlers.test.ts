import { test } from "node:test";
import assert from "node:assert/strict";
import { registerJobHandlers } from "../src/application/register-job-handlers.js";
import { noCharge } from "./support/no-charge.js";
import type { JobHandler, JobWorker } from "../src/application/job-queue.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

void test("R8: registerJobHandlers registra notification.settlement, notification.card-cutoff e installment.charge", () => {
    const registered: string[] = [];
    const worker: JobWorker = {
        register: (name: string, _handler: JobHandler) => {
            registered.push(name);
        },
        start: () => Promise.resolve(),
        stop: () => Promise.resolve(),
    };
    const repos = createMemoryRepositories({ seedCatalog: false });
    registerJobHandlers(worker, {
        zones: fixedTimeZoneResolver(),
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        charge: noCharge,
    });
    assert.deepEqual(registered, ["notification.settlement", "notification.card-cutoff", "installment.charge"]);
    registered.length = 0;
    registerJobHandlers(worker, {
        zones: fixedTimeZoneResolver(),
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        charge: noCharge,
        paymentReminders: {
            users: repos.userRepository,
            accounts: repos.accountRepository,
            movements: repos.movementRepository,
            purchases: repos.installmentPurchaseRepository,
            recurringPayments: repos.recurringPaymentRepository,
            notifications: repos.notificationRepository,
            preferences: repos.userPreferencesRepository,
            zones: fixedTimeZoneResolver(),
            personalDebts: repos.personalDebtRepository,
            contacts: repos.contactRepository,
            householdDebts: repos.householdDebtRepository,
            memberships: repos.groupMembershipRepository,
            groups: repos.groupRepository,
            unitOfWork: repos.unitOfWork,
        },
    });
    assert.ok(registered.includes("notification.payment-reminders"));
});
