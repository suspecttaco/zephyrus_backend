import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { createChargeInstallment } from "../../src/application/installment-charge-wiring.js";
import { INSTALLMENT_CHARGE_JOB, installmentChargeJobId } from "../../src/application/installment-charge-job.js";
import { registerJobHandlers } from "../../src/application/register-job-handlers.js";
import { ScheduleInstallmentCharges } from "../../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import { PreferencesTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import { Account } from "../../src/domain/entities/account.js";
import { UserPreferences } from "../../src/domain/entities/user-preferences.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { AccountType } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import {
    enabledRedis,
    newWorker,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    sleep,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";

const NOW = new Date("2026-12-16T18:00:00Z");
let skip: string | false = false;
let dataSource: DataSource;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[installment-charge-worker.itest] ${skip}`);
    }
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

function redisTest(name: string, body: () => Promise<void>): void {
    void test(name, async (t) => {
        if (skip) {
            t.skip(skip);
            return;
        }
        await body();
    });
}

type Repos = ReturnType<typeof createPostgresRepositories>;

async function freshRepos(): Promise<Repos> {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    return repos;
}

async function seedPurchase(repos: Repos, installments = 6): Promise<{ card: Account; purchase: InstallmentPurchase }> {
    const card = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
    });
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 1_000 * installments,
        totalInstallments: installments,
        monthlyPaymentInCents: 1_000,
        schedule: { chargeDay: 15, today: { year: 2026, month: 12, day: 1 }, cycle: null },
    });
    card.reserveCredit(purchase.remainingDebt);
    await repos.accountRepository.save(card);
    await repos.installmentPurchaseRepository.save(purchase);
    return { card, purchase };
}

function handlerDeps(repos: Repos) {
    return {
        zones: fixedTimeZoneResolver(),
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        charge: createChargeInstallment({
            zones: fixedTimeZoneResolver(),
            purchases: repos.installmentPurchaseRepository,
            movements: repos.movementRepository,
            accounts: repos.accountRepository,
            events: repos.eventRepository,
            auditLogs: repos.auditLogRepository,
            unitOfWork: repos.unitOfWork,
        }),
        now: () => NOW,
    };
}

async function counts(accountId: string) {
    const [movements] = await dataSource.query<{ n: string; numbers: number[] }[]>(
        `SELECT count(*) AS n, array_agg(installment_number ORDER BY installment_number) AS numbers
         FROM movements WHERE account_id = $1 AND installment_number IS NOT NULL`,
        [accountId],
    );
    const [events] = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM eventos_dominio WHERE tipo = 'installment_purchase.charged'`,
    );
    const [audits] = await dataSource.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM audit_logs WHERE accion = 'installment_purchase.charged'`,
    );
    const [account] = await dataSource.query<{ balance_cents: string; installment_reserved_cents: string }[]>(
        `SELECT balance_cents, installment_reserved_cents FROM accounts WHERE id = $1`,
        [accountId],
    );
    return {
        movements: Number(movements.n),
        numbers: movements.numbers,
        events: Number(events.n),
        audits: Number(audits.n),
        balance: Number(account.balance_cents),
        reserved: Number(account.installment_reserved_cents),
    };
}

redisTest(
    "R6 R7: barrido -> job BullMQ -> ChargeInstallment con dos workers carga una sola vez, con evento y auditoria",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const workers = [newWorker(config, watcher), newWorker(config, watcher)];
        try {
            const { card, purchase } = await seedPurchase(repos);
            const scheduler = new ScheduleInstallmentCharges(
                repos.installmentPurchaseRepository,
                repos.accountRepository,
                queue,
                { batch: 2, enqueueTimeoutMs: 2000 },
            );
            for (const worker of workers) {
                registerJobHandlers(worker, handlerDeps(repos));
                await worker.start();
            }
            assert.deepEqual(await scheduler.execute({ now: NOW }), {
                found: 1,
                enqueued: 1,
                duplicates: 0,
                failed: 0,
            });
            await until(async () => (await counts(card.id)).movements === 1);
            await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);

            const again = await scheduler.execute({ now: NOW });
            assert.equal(again.found, 0, "tras cargar, la compra ya no vence hoy");
            assert.equal(
                (
                    await queue.enqueue(
                        INSTALLMENT_CHARGE_JOB,
                        { purchaseId: purchase.id, installmentNumber: 1 },
                        { jobId: installmentChargeJobId(purchase.id, 1, "2026-12-17") },
                    )
                ).duplicate,
                false,
                "un job de un numero ya cargado se acepta pero no tiene efecto",
            );
            await sleep(600);
            await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);
            assert.deepEqual(await counts(card.id), {
                movements: 1,
                numbers: [1],
                events: 1,
                audits: 1,
                balance: 1_000,
                reserved: 5_000,
            });
        } finally {
            await Promise.allSettled(workers.map((worker) => worker.stop()));
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest("R6: un barrido atrasado carga las mensualidades vencidas en orden con su fecha de corte", async () => {
    const repos = await freshRepos();
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const worker = newWorker(config, watcher);
    try {
        const { card } = await seedPurchase(repos);
        const scheduler = new ScheduleInstallmentCharges(
            repos.installmentPurchaseRepository,
            repos.accountRepository,
            queue,
            { batch: 200, enqueueTimeoutMs: 2000 },
        );
        const late = new Date("2027-02-20T18:00:00Z");
        registerJobHandlers(worker, { ...handlerDeps(repos), now: () => late });
        await worker.start();
        assert.equal((await scheduler.execute({ now: late })).enqueued, 1);
        await until(async () => (await counts(card.id)).movements === 3);
        const rows = await dataSource.query<{ date: Date; installment_number: number }[]>(
            `SELECT date, installment_number FROM movements WHERE account_id = $1 ORDER BY installment_number`,
            [card.id],
        );
        assert.deepEqual(
            rows.map((row) => [row.installment_number, row.date.toISOString()]),
            [
                [1, "2026-12-15T18:00:00.000Z"],
                [2, "2027-01-15T18:00:00.000Z"],
                [3, "2027-02-15T18:00:00.000Z"],
            ],
        );
        const stored = await counts(card.id);
        assert.deepEqual([stored.balance, stored.reserved, stored.events], [3_000, 3_000, 3]);
        const [identity] = await dataSource.query<{ reserved: string; debt: string }[]>(
            `SELECT a.installment_reserved_cents AS reserved,
                    COALESCE(SUM(p.monthly_payment_cents * (p.total_installments - p.paid_installments - p.advanced_installments) - p.partial_paid_cents), 0) AS debt
             FROM accounts a LEFT JOIN installment_purchases p ON p.account_id = a.id AND p.active
             WHERE a.id = $1 GROUP BY a.id`,
            [card.id],
        );
        assert.equal(Number(identity.reserved), Number(identity.debt), "reserva = deuda restante de las activas");
    } finally {
        await worker.stop();
        await queue.close();
        await obliterate(config);
    }
});

redisTest(
    "R6, R22: compra cancelada o tarjeta borrada despues de encolar termina sin efecto ni reintentos",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const worker = newWorker(config, watcher);
        try {
            const { card, purchase } = await seedPurchase(repos);
            const scheduler = new ScheduleInstallmentCharges(
                repos.installmentPurchaseRepository,
                repos.accountRepository,
                queue,
                { batch: 200, enqueueTimeoutMs: 2000 },
            );
            assert.equal((await scheduler.execute({ now: NOW })).enqueued, 1);
            const stored = await repos.installmentPurchaseRepository.findById(purchase.id);
            assert.ok(stored);
            stored.cancel();
            await repos.installmentPurchaseRepository.save(stored);
            registerJobHandlers(worker, handlerDeps(repos));
            await worker.start();
            await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);
            await sleep(300);
            const after = await counts(card.id);
            assert.deepEqual([after.movements, after.events, after.audits], [0, 0, 0]);
            assert.equal((await queue.stats()).failed, 0);
        } finally {
            await worker.stop();
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest(
    "N81 R11: barrido y handler comparten reloj y zonas: a las 23:30 del dia 15 en UTC-7 la mensualidad vence en Mazatlan y aun no en Mexico",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const worker = newWorker(config, watcher);
        const zones = new PreferencesTimeZoneResolver(repos.userPreferencesRepository);
        const clock = new Date("2026-12-16T06:30:00Z");
        try {
            const { card } = await seedPurchase(repos);
            await repos.userPreferencesRepository.save(
                UserPreferences.empty(DEMO_USER_ID).apply({ timeZone: "America/Mazatlan" }, clock).preferences,
            );
            const scheduler = new ScheduleInstallmentCharges(
                repos.installmentPurchaseRepository,
                repos.accountRepository,
                queue,
                { batch: 200, enqueueTimeoutMs: 2000 },
                undefined,
                undefined,
                zones,
            );
            const charge = createChargeInstallment({
                purchases: repos.installmentPurchaseRepository,
                movements: repos.movementRepository,
                accounts: repos.accountRepository,
                events: repos.eventRepository,
                auditLogs: repos.auditLogRepository,
                unitOfWork: repos.unitOfWork,
                zones,
            });
            registerJobHandlers(worker, { ...handlerDeps(repos), charge, now: () => clock, zones });
            await worker.start();
            assert.equal((await scheduler.execute({ now: clock })).enqueued, 1);
            await until(async () => (await counts(card.id)).movements === 1);
            const [row] = await dataSource.query<{ date: Date }[]>(`SELECT date FROM movements WHERE account_id = $1`, [
                card.id,
            ]);
            assert.equal(row.date.toISOString(), "2026-12-15T19:00:00.000Z");

            await repos.userPreferencesRepository.save(
                UserPreferences.empty(DEMO_USER_ID).apply({ timeZone: "America/Mexico_City" }, clock).preferences,
            );
            assert.equal((await scheduler.execute({ now: new Date("2027-01-15T05:59:00Z") })).found, 0);
        } finally {
            await worker.stop();
            await queue.close();
            await obliterate(config);
        }
    },
);
