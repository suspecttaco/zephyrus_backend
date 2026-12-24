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
        purchases: repos.installmentPurchaseRepository,
        charge: noCharge,
    });
    assert.deepEqual(registered, ["notification.settlement", "notification.card-cutoff", "installment.charge"]);
});
