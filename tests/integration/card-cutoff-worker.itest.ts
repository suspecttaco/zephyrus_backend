import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CARD_CUTOFF_JOB } from "../../src/application/card-cutoff-job.js";
import { registerJobHandlers } from "../../src/application/register-job-handlers.js";
import { noCharge } from "../support/no-charge.js";
import { ScheduleCardCutoffReminders } from "../../src/application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { PreferencesTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import { Account } from "../../src/domain/entities/account.js";
import { UserPreferences } from "../../src/domain/entities/user-preferences.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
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

const NOW = new Date("2026-12-13T18:00:00Z");
let skip: string | false = false;
let dataSource: DataSource;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[card-cutoff-worker.itest] ${skip}`);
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

async function freshRepos() {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    return repos;
}

async function seedCard(
    repos: ReturnType<typeof createPostgresRepositories>,
    userId: string,
    spent: number,
    cutOffDay = 15,
    paymentDueDays?: number,
): Promise<Account> {
    const account = Account.create({
        id: randomUUID(),
        userId,
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay,
        paymentDueDays,
    });
    if (spent > 0) account.applyMovement(MovementType.EXPENSE, Money.fromCents(spent));
    await repos.accountRepository.save(account);
    return account;
}

const reminders = async (): Promise<{ usuario_id: string; cuenta_id: string; fecha_corte: string }[]> =>
    dataSource.query(
        `SELECT usuario_id, cuenta_id, to_char(fecha_corte, 'YYYY-MM-DD') AS fecha_corte
         FROM notificaciones WHERE tipo = 'CARD_CUTOFF_REMINDER' ORDER BY cuenta_id`,
    );

function handlerDeps(repos: ReturnType<typeof createPostgresRepositories>) {
    return {
        zones: fixedTimeZoneResolver(),
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        charge: noCharge,
        now: () => NOW,
    };
}

redisTest(
    "R5 R6 R8 R16: barrido -> job BullMQ -> handler -> bandeja, sin duplicar con dos workers ni con otro barrido",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const workers = [newWorker(config, watcher), newWorker(config, watcher)];
        try {
            const mine = await seedCard(repos, DEMO_USER_ID, 125_000);
            const theirs = await seedCard(repos, OTHER_USER_ID, 4_000, 16);
            const idle = await seedCard(repos, DEMO_USER_ID, 0, 15);
            await seedCard(repos, DEMO_USER_ID, 9_000, 28);
            const scheduler = new ScheduleCardCutoffReminders(
                repos.accountRepository,
                queue,
                {
                    batch: 2,
                    enqueueTimeoutMs: 2000,
                },
                repos.userPreferencesRepository,
            );
            for (const worker of workers) {
                registerJobHandlers(worker, handlerDeps(repos));
                await worker.start();
            }
            assert.deepEqual(await scheduler.execute({ now: NOW }), {
                found: 3,
                enqueued: 3,
                duplicates: 0,
                failed: 0,
            });
            await until(async () => (await reminders()).length === 2);
            await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);
            assert.deepEqual(
                await reminders(),
                [
                    { usuario_id: mine.userId, cuenta_id: mine.id, fecha_corte: "2026-12-15" },
                    { usuario_id: theirs.userId, cuenta_id: theirs.id, fecha_corte: "2026-12-16" },
                ].sort((a, b) => (a.cuenta_id < b.cuenta_id ? -1 : 1)),
            );
            const spent = await repos.accountRepository.findById(idle.id);
            assert.ok(spent);
            spent.applyMovement(MovementType.EXPENSE, Money.fromCents(7_500));
            await repos.accountRepository.save(spent);
            for (let round = 0; round < 2; round += 1) {
                assert.deepEqual(await scheduler.execute({ now: NOW }), {
                    found: 3,
                    enqueued: 3,
                    duplicates: 0,
                    failed: 0,
                });
                await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);
                assert.deepEqual(
                    (await reminders()).map((row) => row.cuenta_id),
                    [mine.id, theirs.id, idle.id].sort(),
                );
            }
            const [message] = await dataSource.query<{ mensaje: string; monto_centavos: string }[]>(
                `SELECT mensaje, monto_centavos FROM notificaciones WHERE cuenta_id = $1`,
                [mine.id],
            );
            assert.match(
                message.mensaje,
                /^Tu tarjeta Visa corta el 15\/12\/\d{4} \(en \d+ días?\)\. Saldo usado: \$1,250\.00\./,
            );
            assert.equal(Number(message.monto_centavos), 125_000);
        } finally {
            await Promise.allSettled(workers.map((worker) => worker.stop()));
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest("R6 R16: saldo cero y cuenta borrada despues de encolar no generan aviso ni reintentos", async () => {
    const repos = await freshRepos();
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const worker = newWorker(config, watcher);
    try {
        const settled = await seedCard(repos, DEMO_USER_ID, 0);
        const doomed = await seedCard(repos, OTHER_USER_ID, 5_000);
        const scheduler = new ScheduleCardCutoffReminders(
            repos.accountRepository,
            queue,
            {
                batch: 200,
                enqueueTimeoutMs: 2000,
            },
            repos.userPreferencesRepository,
        );
        assert.equal((await scheduler.execute({ now: NOW })).enqueued, 2);
        await repos.accountRepository.delete(doomed.id);
        registerJobHandlers(worker, handlerDeps(repos));
        await worker.start();
        await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);
        await sleep(300);
        assert.deepEqual(await reminders(), []);
        const stats = await queue.stats();
        assert.deepEqual([stats.failed, stats.deadLettered], [0, 0]);
        assert.ok(settled.id);
    } finally {
        await worker.stop();
        await queue.close();
        await obliterate(config);
    }
});

redisTest("R6 R16: un payload invalido va a la DLQ sin reintentos", async () => {
    const repos = await freshRepos();
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const worker = newWorker(config, watcher);
    try {
        registerJobHandlers(worker, handlerDeps(repos));
        await worker.start();
        await queue.enqueue(CARD_CUTOFF_JOB, { accountId: "no-uuid", cutOffDate: "2026-12-15" }, { jobId: "bad-1" });
        await until(async () => (await queue.stats()).deadLettered === 1);
        const [letter] = await queue.deadLetters();
        assert.deepEqual([letter.reason, letter.attempts], ["invalid payload", 1]);
        assert.deepEqual(await reminders(), []);
    } finally {
        await worker.stop();
        await queue.close();
        await obliterate(config);
    }
});

redisTest(
    "R10: barrido -> job -> handler deja el plazo y la fecha limite en el mensaje y lee los dias editados tras encolar",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const worker = newWorker(config, watcher);
        try {
            const withDays = await seedCard(repos, DEMO_USER_ID, 125_000, 15, 20);
            const edited = await seedCard(repos, OTHER_USER_ID, 4_000, 15, 20);
            const scheduler = new ScheduleCardCutoffReminders(
                repos.accountRepository,
                queue,
                {
                    batch: 200,
                    enqueueTimeoutMs: 2000,
                },
                repos.userPreferencesRepository,
            );
            assert.equal((await scheduler.execute({ now: NOW })).enqueued, 2);
            await repos.accountRepository.save(edited.update({ name: edited.name, paymentDueDays: 5 }));
            registerJobHandlers(worker, handlerDeps(repos));
            await worker.start();
            await until(async () => (await reminders()).length === 2);
            const messages = async (accountId: string): Promise<string> =>
                (
                    await dataSource.query<{ mensaje: string }[]>(
                        `SELECT mensaje FROM notificaciones WHERE cuenta_id = $1`,
                        [accountId],
                    )
                )[0].mensaje;
            assert.match(await messages(withDays.id), /tendrás 20 días para pagar, hasta el 04\/01\/2027\./);
            assert.match(await messages(edited.id), /tendrás 5 días para pagar, hasta el 20\/12\/2026\./);
        } finally {
            await worker.stop();
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest(
    "N81 R11: barrido y handler comparten reloj y zonas: a las 23:30 del dia de corte en UTC-7 avisa a quien esta en Mazatlan y no a quien esta en Mexico",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const worker = newWorker(config, watcher);
        const zones = new PreferencesTimeZoneResolver(repos.userPreferencesRepository);
        const clock = new Date("2026-12-16T06:30:00Z");
        try {
            await repos.userPreferencesRepository.save(
                UserPreferences.empty(DEMO_USER_ID).apply({ timeZone: "America/Mazatlan", reminderLeadDays: 0 }, clock)
                    .preferences,
            );
            const mazatlan = await seedCard(repos, DEMO_USER_ID, 125_000, 15);
            await seedCard(repos, OTHER_USER_ID, 4_000, 15);
            await repos.userPreferencesRepository.save(
                UserPreferences.empty(OTHER_USER_ID).apply({ reminderLeadDays: 0 }, clock).preferences,
            );
            const scheduler = new ScheduleCardCutoffReminders(
                repos.accountRepository,
                queue,
                { batch: 200, enqueueTimeoutMs: 2000 },
                repos.userPreferencesRepository,
                undefined,
                zones,
            );
            registerJobHandlers(worker, { ...handlerDeps(repos), now: () => clock, zones });
            await worker.start();
            assert.deepEqual(await scheduler.execute({ now: clock }), {
                found: 1,
                enqueued: 1,
                duplicates: 0,
                failed: 0,
            });
            await until(async () => (await reminders()).length === 1);
            assert.deepEqual(await reminders(), [
                { usuario_id: DEMO_USER_ID, cuenta_id: mazatlan.id, fecha_corte: "2026-12-15" },
            ]);
        } finally {
            await worker.stop();
            await queue.close();
            await obliterate(config);
        }
    },
);
