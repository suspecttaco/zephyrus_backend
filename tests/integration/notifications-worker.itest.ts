import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import {
    NOTIFICATION_JOB,
    notificationJobId,
} from "../../src/application/settlement-observers/queue-notification-observer.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { SettlementTransition } from "../../src/domain/entities/settlement-transition.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { spawnTs } from "../support/process-helpers.js";
import {
    enabledRedis,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";
import { openTestDataSource, resetTables, resolveTestDatabase } from "./postgres-test-support.js";

const WORKER = "src/worker.ts";
const RECONCILE_CLI = "src/infrastructure/notifications/cli/reconcile.ts";
const APPLICATION_NAME = "zephyrus-api";
let skip: string | false = false;
let dataSource: DataSource;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[notifications-worker.itest] ${skip}`);
    }
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

function workerTest(name: string, body: () => Promise<void>): void {
    void test(name, async (t) => {
        if (skip) {
            t.skip(skip);
            return;
        }
        await body();
    });
}

function envFor(
    config: ReturnType<typeof testQueueConfig>,
    extra: Record<string, string> = {},
): Record<string, string> {
    return {
        REDIS_URL,
        QUEUE_PREFIX: config.prefix,
        QUEUE_NAME: config.name,
        QUEUE_SHUTDOWN_TIMEOUT_MS: "2000",
        QUEUE_BACKOFF_BASE_MS: "50",
        QUEUE_BACKOFF_MAX_MS: "200",
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: resolveTestDatabase().url,
        DATABASE_POOL_MAX: "3",
        NOTIFICATIONS_RECONCILE_INTERVAL_MS: "1000",
        NOTIFICATIONS_RECONCILE_GRACE_SECONDS: "5",
        ...extra,
    };
}

async function seedEntry(ageSeconds: number): Promise<string> {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const settlementId = randomUUID();
    await repos.settlementRepository.save(
        SettlementPayment.create({
            id: settlementId,
            groupId: DEMO_GROUP_ID,
            fromUserId: OTHER_USER_ID,
            toUserId: DEMO_USER_ID,
            amountInCents: 250,
        }),
    );
    const entry = SettlementTransition.restore({
        id: randomUUID(),
        settlementId,
        fromStatus: null,
        toStatus: SettlementStatus.CALCULATED_PENDING,
        actorUserId: DEMO_USER_ID,
        notes: null,
        createdAt: new Date(Date.now() - ageSeconds * 1000),
    });
    await repos.settlementHistoryRepository.append(entry);
    return entry.id;
}

const notificationRows = () =>
    dataSource.query<{ usuario_id: string; historial_id: string; mensaje: string }[]>(
        `SELECT usuario_id, historial_id, mensaje FROM notificaciones`,
    );

async function waitForNoConnections(): Promise<void> {
    await until(async () => {
        const rows = await dataSource.query<{ total: string }[]>(
            "SELECT count(*) AS total FROM pg_stat_activity WHERE application_name = $1",
            [APPLICATION_NAME],
        );
        return Number(rows[0].total) === 0;
    }, 5000);
}

workerTest(
    "R8 R18: el proceso worker real consume un trabajo encolado, persiste y termina con 0 ante SIGTERM",
    async () => {
        const entryId = await seedEntry(0);
        const config = testQueueConfig(randomPrefix());
        const queue = new BullMqJobQueue(config, enabledRedis(), new ConnectionWatcher(() => undefined));
        const worker = spawnTs(WORKER, [], envFor(config));
        try {
            await worker.waitForOutput(/"event":"worker_started"/);
            await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: entryId }, { jobId: notificationJobId(entryId) });
            await until(async () => (await notificationRows()).length === 1);
            const [row] = await notificationRows();
            assert.deepEqual([row.usuario_id, row.historial_id], [OTHER_USER_ID, entryId]);
            assert.equal(row.mensaje, "Se creó una liquidación por $2.50.");

            worker.child.kill("SIGTERM");
            const result = await worker.exited;
            assert.equal(result.code, 0, result.stderr);
            assert.ok(result.stdout.includes('"event":"server_stopping"'));
            assert.ok(!result.stderr.includes("failed to close"), result.stderr);
            await waitForNoConnections();
        } finally {
            worker.child.kill("SIGKILL");
            await queue.close();
            await obliterate(config);
        }
    },
);

workerTest("R8: sin PERSISTENCE_DRIVER=postgres el worker sale con 1 y un mensaje claro sin arrancar", async () => {
    const config = testQueueConfig(randomPrefix());
    const env = envFor(config);
    delete (env as Partial<Record<string, string>>).PERSISTENCE_DRIVER;
    const result = await spawnTs(WORKER, [], env).exited;
    assert.equal(result.code, 1);
    assert.match(result.stderr, /PERSISTENCE_DRIVER resolves to memory/);
    assert.ok(!result.stdout.includes("worker_started"));
});

workerTest(
    "R9: al arrancar, el barrido del worker recupera una entrada sin notificar sin que nadie encole el trabajo",
    async () => {
        const entryId = await seedEntry(600);
        const config = testQueueConfig(randomPrefix());
        const worker = spawnTs(WORKER, [], envFor(config));
        try {
            await worker.waitForOutput(/"event":"worker_started"/);
            await until(async () => (await notificationRows()).length === 1, 15_000);
            assert.equal((await notificationRows())[0].historial_id, entryId);
            await worker.waitForOutput(/"event":"reconcile_swept".*"found":1,"enqueued":1/);
            worker.child.kill("SIGTERM");
            assert.equal((await worker.exited).code, 0);
        } finally {
            worker.child.kill("SIGKILL");
            await obliterate(config);
        }
    },
);

workerTest("R9: el comando notifications:reconcile imprime los contadores en JSON y sale con 0", async () => {
    await seedEntry(600);
    const config = testQueueConfig(randomPrefix());
    try {
        const first = await spawnTs(RECONCILE_CLI, [], envFor(config)).exited;
        assert.equal(first.code, 0, first.stderr);
        assert.deepEqual(JSON.parse(first.stdout.trim()), { found: 1, enqueued: 1, duplicates: 0, failed: 0 });
        const second = await spawnTs(RECONCILE_CLI, [], envFor(config)).exited;
        assert.equal(second.code, 0, second.stderr);
        assert.deepEqual(JSON.parse(second.stdout.trim()), { found: 1, enqueued: 0, duplicates: 1, failed: 0 });
        await waitForNoConnections();
    } finally {
        await obliterate(config);
    }
});

workerTest(
    "R9: el comando sale con 1 ante configuracion invalida, cola o persistencia en memoria, y Redis o base inaccesibles",
    async () => {
        await seedEntry(600);
        const config = testQueueConfig(randomPrefix());
        const SENTINEL = "VALUESENTINEL";
        const cases: [string, Record<string, string>, RegExp][] = [
            ["configuracion", { NOTIFICATIONS_RECONCILE_BATCH: SENTINEL }, /NOTIFICATIONS_RECONCILE_BATCH/],
            ["persistencia en memoria", { PERSISTENCE_DRIVER: "memory" }, /PERSISTENCE_DRIVER resolves to memory/],
            [
                "Redis inaccesible",
                { REDIS_URL: "redis://127.0.0.1:1", QUEUE_DRIVER: "redis" },
                /notifications:reconcile/,
            ],
            [
                "base inaccesible",
                { DATABASE_URL: "postgres://u:SECRETPASS@127.0.0.1:1/x", DATABASE_CONNECT_TIMEOUT_MS: "1000" },
                /database unreachable/,
            ],
        ];
        for (const [label, extra, message] of cases) {
            const result = await spawnTs(RECONCILE_CLI, [], envFor(config, extra)).exited;
            assert.equal(result.code, 1, label);
            assert.match(result.stderr, message, label);
            assert.equal(result.stdout.trim(), "", label);
            assert.ok(!result.stderr.includes(SENTINEL) && !result.stderr.includes("SECRETPASS"), label);
        }
        const memoryQueue = envFor(config);
        delete (memoryQueue as Partial<Record<string, string>>).REDIS_URL;
        const result = await spawnTs(RECONCILE_CLI, [], memoryQueue).exited;
        assert.equal(result.code, 1);
        assert.match(result.stderr, /QUEUE_DRIVER resolves to memory/);
    },
);
