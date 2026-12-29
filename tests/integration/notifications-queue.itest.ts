import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { nack } from "../../src/application/job-queue.js";
import { registerJobHandlers } from "../../src/application/register-job-handlers.js";
import { noCharge } from "../support/no-charge.js";
import { SettlementEventPublisher } from "../../src/application/settlement-events.js";
import {
    NOTIFICATION_JOB,
    QueueNotificationObserver,
    notificationJobId,
} from "../../src/application/settlement-observers/queue-notification-observer.js";
import { ReconcileNotifications } from "../../src/application/use-cases/notifications/reconcile-notifications.js";
import { CreateSettlement } from "../../src/application/use-cases/settlements/create-settlement.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { SettlementTransition } from "../../src/domain/entities/settlement-transition.js";
import { SettlementStatus, UserRole } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { seedFixtures } from "../contracts/fixtures.js";
import { spawnTs } from "../support/process-helpers.js";
import { liveCall, liveHousehold } from "../support/live-api.js";
import {
    enabledRedis,
    newWorker,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    sleep,
    startProxy,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";
import { openTestDataSource, resetTables, resolveTestDatabase } from "./postgres-test-support.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";

const JWT_SECRET = "notifications-queue-jwt-secret-0123456789-abcdef";
const LISTENING = /"event":"server_started".*"port":(\d+)/;
let skip: string | false = false;
let dataSource: DataSource;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[notifications-queue.itest] ${skip}`);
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

const countNotifications = async (): Promise<number> =>
    Number((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM notificaciones`))[0].total);

function serverEnv(config: ReturnType<typeof testQueueConfig>, env: Record<string, string> = {}) {
    return {
        JWT_SECRET,
        PORT: "0",
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: resolveTestDatabase().url,
        DATABASE_POOL_MAX: "4",
        REDIS_URL,
        QUEUE_PREFIX: config.prefix,
        QUEUE_NAME: config.name,
        QUEUE_SHUTDOWN_TIMEOUT_MS: "2000",
        QUEUE_ENQUEUE_TIMEOUT_MS: "300",
        QUEUE_BACKOFF_BASE_MS: "50",
        QUEUE_BACKOFF_MAX_MS: "200",
        NOTIFICATIONS_RECONCILE_INTERVAL_MS: "1000",
        NOTIFICATIONS_RECONCILE_GRACE_SECONDS: "5",
        ...env,
    };
}

redisTest(
    "R6 R8 R18: servidor con worker embebido, cola BullMQ real y Postgres: transicion -> notificacion visible por HTTP",
    async () => {
        await resetTables(dataSource);
        const config = testQueueConfig(randomPrefix());
        const server = spawnTs("src/server.ts", [], serverEnv(config));
        try {
            const base = `http://127.0.0.1:${(await server.waitForOutput(LISTENING))[1]}`;
            const house = await liveHousehold(base);
            const id = await house.createSettlement(1250);
            const [created] = await house.waitForInbox(house.beto, 1);
            assert.equal(created.type, "SETTLEMENT_CREATED");
            assert.equal(created.message, "Se creó una liquidación por $12.50.");
            assert.deepEqual(await house.inbox(house.ana), []);

            const notified = await liveCall(base, "PATCH", `/api/v1/liquidaciones/${id}/notificada`, house.ana.token);
            assert.equal(notified.status, 200);
            const items = await house.waitForInbox(house.beto, 2);
            assert.deepEqual(
                items.map((item) => item.type),
                ["SETTLEMENT_NOTIFIED", "SETTLEMENT_CREATED"],
            );
            const count = await liveCall(base, "GET", "/api/v1/notificaciones/no-leidas", house.beto.token);
            assert.equal(count.body.unreadCount, 2);
            const read = await liveCall(
                base,
                "PATCH",
                `/api/v1/notificaciones/${String(items[0].id)}/leida`,
                house.beto.token,
            );
            assert.equal(read.status, 200);
            assert.equal(
                (await liveCall(base, "GET", "/api/v1/notificaciones/no-leidas", house.beto.token)).body.unreadCount,
                1,
            );
            assert.equal(
                (await liveCall(base, "GET", `/api/v1/notificaciones/${String(items[0].id)}`, house.ana.token)).status,
                404,
            );

            server.child.kill("SIGTERM");
            const result = await server.exited;
            assert.equal(result.code, 0, result.stderr);
            assert.ok(result.stdout.includes('"event":"server_closed"'));
            assert.ok(!result.stderr.includes("failed to close"), result.stderr);
        } finally {
            server.child.kill("SIGKILL");
            await obliterate(config);
        }
    },
);

redisTest(
    "R9 R6: con Redis caido durante la transicion el HTTP responde igual y el barrido entrega el aviso al volver",
    async () => {
        await resetTables(dataSource);
        const config = testQueueConfig(randomPrefix());
        const proxy = await startProxy(REDIS_URL);
        const server = spawnTs("src/server.ts", [], serverEnv(config, { REDIS_URL: proxy.url }));
        try {
            const base = `http://127.0.0.1:${(await server.waitForOutput(LISTENING))[1]}`;
            const house = await liveHousehold(base);
            await proxy.pause();
            await sleep(200);
            const started = Date.now();
            const id = await house.createSettlement(500);
            assert.ok(Date.now() - started < 2000, "la creacion no espera a Redis");
            const notified = await liveCall(base, "PATCH", `/api/v1/liquidaciones/${id}/notificada`, house.ana.token);
            assert.equal(notified.status, 200);
            assert.deepEqual(await house.inbox(house.beto), []);
            await until(() => server.errorOutput().includes('"event":"notification_enqueue_failed"'), 5000);
            assert.ok(!server.errorOutput().includes("historyEntryId"));

            await proxy.resume();
            const items = await house.waitForInbox(house.beto, 2, 30_000);
            assert.deepEqual(
                items.map((item) => item.type),
                ["SETTLEMENT_NOTIFIED", "SETTLEMENT_CREATED"],
            );
            server.child.kill("SIGTERM");
            assert.equal((await server.exited).code, 0);
        } finally {
            server.child.kill("SIGKILL");
            await proxy.close();
            await obliterate(config);
        }
    },
);

redisTest(
    "R7: el mismo trabajo repetido, reencolado con otros ids y recuperado de la DLQ deja una notificacion por destinatario",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const failing = newWorker(config, watcher);
        const working = newWorker(config, watcher);
        try {
            const settlementId = randomUUID();
            const entry = SettlementTransition.create({
                id: randomUUID(),
                settlementId,
                fromStatus: null,
                toStatus: SettlementStatus.CALCULATED_PENDING,
                actorUserId: DEMO_USER_ID,
            });
            await repos.settlementRepository.save(
                SettlementPayment.create({
                    id: settlementId,
                    groupId: DEMO_GROUP_ID,
                    fromUserId: OTHER_USER_ID,
                    toUserId: DEMO_USER_ID,
                    amountInCents: 300,
                }),
            );
            await repos.settlementHistoryRepository.append(entry);

            failing.register(NOTIFICATION_JOB, () => Promise.resolve(nack("rechazado a proposito", { retry: false })));
            await failing.start();
            const jobId = notificationJobId(entry.id);
            await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: entry.id }, { jobId });
            await until(async () => (await queue.stats()).deadLettered === 1);
            await failing.stop();
            assert.equal(await countNotifications(), 0);

            registerJobHandlers(working, {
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
            await working.start();
            assert.equal(await queue.retryDeadLetter(jobId), true);
            await until(async () => (await countNotifications()) === 1);
            for (const copy of ["manual-1", "manual-2", "manual-3"]) {
                await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: entry.id }, { jobId: copy });
            }
            await until(async () => (await queue.stats()).waiting === 0 && (await queue.stats()).active === 0);
            await sleep(300);
            assert.equal(await countNotifications(), 1);
            const [row] = await dataSource.query<{ usuario_id: string }[]>(`SELECT usuario_id FROM notificaciones`);
            assert.equal(row.usuario_id, OTHER_USER_ID);
            assert.equal(
                (await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: entry.id }, { jobId })).duplicate,
                true,
            );
        } finally {
            await Promise.allSettled([failing.stop(), working.stop()]);
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest("R7 R18: un payload invalido va a la DLQ con su motivo y sin reintentos", async () => {
    const repos = await freshRepos();
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const worker = newWorker(config, watcher);
    try {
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
        await worker.start();
        await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: "no-es-uuid" }, { jobId: "bad-payload" });
        await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: randomUUID() }, { jobId: "missing-entry" });
        await until(async () => (await queue.stats()).deadLettered === 2);
        const letters = await queue.deadLetters();
        const reasons = Object.fromEntries(letters.map((letter) => [letter.id, [letter.reason, letter.attempts]]));
        assert.deepEqual(reasons, {
            "bad-payload": ["invalid payload", 1],
            "missing-entry": ["history entry not found", 1],
        });
        assert.equal(await countNotifications(), 0);
    } finally {
        await worker.stop();
        await queue.close();
        await obliterate(config);
    }
});

redisTest(
    "R7 R9: dos workers sobre la misma cola y el barrido concurrente no duplican con 30 transiciones",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const workers = [newWorker(config, watcher), newWorker(config, watcher)];
        try {
            for (const worker of workers) {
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
                await worker.start();
            }
            const publisher = new SettlementEventPublisher();
            publisher.subscribe(new QueueNotificationObserver(queue, 2000, () => undefined));
            const create = new CreateSettlement(
                repos.groupRepository,
                repos.groupMembershipRepository,
                repos.settlementRepository,
                repos.settlementHistoryRepository,
                repos.unitOfWork,
                new CrossBalanceLedger(repos.crossBalanceRepository),
                publisher,
            );
            const context = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
            for (let index = 0; index < 30; index += 1) {
                await create.execute({
                    context,
                    groupId: DEMO_GROUP_ID,
                    fromUserId: OTHER_USER_ID,
                    toUserId: DEMO_USER_ID,
                    amountInCents: 100 + index,
                });
            }
            await until(async () => (await countNotifications()) === 30, 20_000);

            const sweeps = Array.from(
                { length: 3 },
                () =>
                    new ReconcileNotifications(repos.notificationRepository, queue, {
                        reconcileGraceSeconds: 5,
                        reconcileWindowHours: 24,
                        reconcileBatch: 200,
                        enqueueTimeoutMs: 2000,
                    }),
            );
            const later = new Date(Date.now() + 60_000);
            const reports = await Promise.all(sweeps.map((sweep) => sweep.execute({ now: later })));
            assert.deepEqual(
                reports.map((report) => report.found),
                [0, 0, 0],
            );
            await sleep(300);
            const [{ total, entries }] = await dataSource.query<{ total: string; entries: string }[]>(
                `SELECT count(*) AS total, count(DISTINCT historial_id) AS entries FROM notificaciones`,
            );
            assert.deepEqual([Number(total), Number(entries)], [30, 30]);
            const stats = await queue.stats();
            assert.equal(stats.deadLettered, 0);
            assert.equal(stats.workers, 2);
        } finally {
            await Promise.allSettled(workers.map((worker) => worker.stop()));
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest(
    "R9: un barrido sobre entradas sin notificar con dos procesos a la vez produce una sola notificacion",
    async () => {
        const repos = await freshRepos();
        const config = testQueueConfig(randomPrefix());
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
        const workers = [newWorker(config, watcher), newWorker(config, watcher)];
        try {
            const create = new CreateSettlement(
                repos.groupRepository,
                repos.groupMembershipRepository,
                repos.settlementRepository,
                repos.settlementHistoryRepository,
                repos.unitOfWork,
                new CrossBalanceLedger(repos.crossBalanceRepository),
            );
            for (let index = 0; index < 5; index += 1) {
                await create.execute({
                    context: { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER },
                    groupId: DEMO_GROUP_ID,
                    fromUserId: OTHER_USER_ID,
                    toUserId: DEMO_USER_ID,
                    amountInCents: 100 + index,
                });
            }
            assert.equal(await countNotifications(), 0);
            for (const worker of workers) {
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
                await worker.start();
            }
            const sweep = () =>
                new ReconcileNotifications(repos.notificationRepository, queue, {
                    reconcileGraceSeconds: 5,
                    reconcileWindowHours: 24,
                    reconcileBatch: 200,
                    enqueueTimeoutMs: 2000,
                }).execute({ now: new Date(Date.now() + 60_000) });
            const reports = await Promise.all([sweep(), sweep()]);
            assert.equal(
                reports.reduce((sum, report) => sum + report.enqueued, 0) +
                    reports.reduce((sum, report) => sum + report.duplicates, 0),
                10,
            );
            await until(async () => (await countNotifications()) === 5, 20_000);
            await sleep(300);
            assert.equal(await countNotifications(), 5);
        } finally {
            await Promise.allSettled(workers.map((worker) => worker.stop()));
            await queue.close();
            await obliterate(config);
        }
    },
);

redisTest("R8: el cierre ordenado deja la cola cerrada y el worker detenido", async () => {
    const repos = await freshRepos();
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const worker = newWorker(config, watcher);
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
    try {
        await worker.start();
        await until(async () => (await queue.stats()).workers === 1);
        await worker.stop();
        await until(async () => (await queue.stats()).workers === 0);
        await queue.close();
        await assert.rejects(queue.stats(), /closed/);
    } finally {
        await obliterate(config);
    }
});
