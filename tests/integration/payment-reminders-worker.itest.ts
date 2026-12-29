import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { registerJobHandlers } from "../../src/application/register-job-handlers.js";
import { SchedulePaymentReminders } from "../../src/application/use-cases/notifications/schedule-payment-reminders.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import { Account } from "../../src/domain/entities/account.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { AccountType, RecurringFrequency } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { noCharge } from "../support/no-charge.js";
import {
    enabledRedis,
    newWorker,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const NOW = new Date("2026-12-15T18:00:00Z");
let skip: string | false = false;
let dataSource: DataSource;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[payment-reminders-worker.itest] ${skip}`);
    }
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

void test("N65 R14, R15: barrido -> BullMQ -> handler en PostgreSQL, sin duplicar con dos workers ni otro barrido", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Nómina", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    await repos.recurringPaymentRepository.save(
        RecurringPayment.create({
            id: randomUUID(),
            userId: DEMO_USER_ID,
            name: "Renta",
            amountInCents: 50_000,
            frequency: RecurringFrequency.MONTHLY,
            payDay: 16,
            payMonth: null,
            startDate: { year: 2026, month: 1, day: 1 },
            accountId: account.id,
            category: null,
            processingDays: 0,
        }),
    );
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const workers = [newWorker(config, watcher), newWorker(config, watcher)];
    const zones = fixedTimeZoneResolver();
    const settled = async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0;
    const stored = (): Promise<unknown[]> =>
        dataSource.query(
            `SELECT tipo, to_char(fecha_vencimiento, 'YYYY-MM-DD') AS fecha, monto_centavos::int AS monto
             FROM notificaciones WHERE usuario_id = $1`,
            [DEMO_USER_ID],
        );
    try {
        for (const worker of workers) {
            registerJobHandlers(worker, {
                zones,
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
                    personalDebts: repos.personalDebtRepository,
                    contacts: repos.contactRepository,
                    householdDebts: repos.householdDebtRepository,
                    memberships: repos.groupMembershipRepository,
                    groups: repos.groupRepository,
                    unitOfWork: repos.unitOfWork,
                    zones,
                    now: () => NOW,
                },
            });
            await worker.start();
        }
        const scheduler = new SchedulePaymentReminders(repos.userRepository, queue, {
            batch: 1,
            enqueueTimeoutMs: 2000,
        });
        for (let sweep = 0; sweep < 2; sweep += 1) {
            assert.equal((await scheduler.execute({ now: NOW })).found, 2);
            await until(async () => (await stored()).length === 1 && (await settled()));
        }
        assert.deepEqual(await stored(), [{ tipo: "RECURRING_PAYMENT_REMINDER", fecha: "2026-12-16", monto: 50_000 }]);
    } finally {
        for (const worker of workers) await worker.stop();
        await queue.close();
        await obliterate(config);
    }
});
