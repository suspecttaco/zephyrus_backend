import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { DataSource } from "typeorm";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { LOG_EVENTS } from "../src/application/logging/logger.js";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { RealtimeHub } from "../src/application/realtime/realtime-hub.js";
import { SettlementEventPublisher } from "../src/application/settlement-events.js";
import { runAfterCommitHook } from "../src/application/unit-of-work.js";
import { NotificationReconciler } from "../src/application/use-cases/notifications/notification-reconciler.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { SerializationFailureError } from "../src/domain/errors.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { FallbackCacheStore, PRIMARY_RETRY_COOLDOWN_MS } from "../src/infrastructure/cache/fallback-cache-store.js";
import { MemoryCacheStore } from "../src/infrastructure/cache/memory-cache-store.js";
import { RedisCacheStore } from "../src/infrastructure/cache/redis-cache-store.js";
import { createRedisConnection } from "../src/infrastructure/connections/redis-connection.js";
import { PostgresUnitOfWork } from "../src/infrastructure/postgres/postgres-unit-of-work.js";
import { TransactionContext } from "../src/infrastructure/postgres/transaction-context.js";
import { ConnectionWatcher } from "../src/infrastructure/queue/queue-connection.js";
import { FallbackLoginAttemptStore } from "../src/infrastructure/security/fallback-login-attempt-store.js";
import { RedisLoginAttemptStore } from "../src/infrastructure/security/redis-login-attempt-store.js";
import { createMemoryRepositories } from "./helpers.js";
import { appendExpense, failingProjection } from "./support/projection-log.js";
import { FakeClock } from "./support/fake-clock.js";
import { FakeRedisCache } from "./support/fake-redis-cache.js";
import { fakeRedis, manualClock } from "./support/login-throttle-support.js";
import { uid } from "./contracts/household-projection-contract.js";

type Level = "debug" | "info" | "warn" | "error";
interface Entry {
    level: Level;
    line: string;
    json: Record<string, unknown>;
}

const SECRET = "SECRETSENTINEL";

function captureLog(): { entries: Entry[]; restore: () => void } {
    const levels: Level[] = ["debug", "info", "warn", "error"];
    const original = Object.fromEntries(levels.map((level) => [level, console[level].bind(console)]));
    const entries: Entry[] = [];
    for (const level of levels) {
        console[level] = (...args: unknown[]): void => {
            assert.equal(args.length, 1, "una sola cadena por linea");
            const line = String(args[0]);
            // Node escribe sus avisos (p. ej. ExperimentalWarning) por la misma consola.
            if (!line.startsWith("{")) return;
            entries.push({ level, line, json: JSON.parse(line) as Record<string, unknown> });
        };
    }
    return {
        entries,
        restore: () => {
            for (const level of levels) console[level] = original[level];
        },
    };
}

async function capturing(run: () => void | Promise<void>): Promise<Entry[]> {
    const capture = captureLog();
    try {
        await run();
    } finally {
        capture.restore();
    }
    return capture.entries;
}

const shape = (entry: Entry): [Level, string, string[]] => [
    entry.level,
    String(entry.json.event),
    Object.keys(entry.json).filter((key) => !["at", "level", "event", "requestId"].includes(key)),
];

void test("R6: domain_event_handler_failed sale en error con type y rejected", async () => {
    const bus = new DomainEventBus();
    bus.subscribe({
        handle: () => {
            throw new Error(`falla ${SECRET}`);
        },
    });
    bus.subscribe({ handle: () => Promise.reject(new Error("rechazo")) });
    const stored = { event: { type: "expense.created" } } as unknown as StoredDomainEvent;
    const entries = await capturing(async () => {
        bus.dispatch(stored);
        await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(entries.map(shape), [
        ["error", "domain_event_handler_failed", ["type", "rejected"]],
        ["error", "domain_event_handler_failed", ["type", "rejected"]],
    ]);
    assert.deepEqual(
        entries.map((entry) => entry.json.rejected),
        [false, true],
    );
    assert.ok(entries.every((entry) => entry.json.type === "expense.created" && !entry.line.includes(SECRET)));
});

void test("R6: after_commit_hook_failed sale en error sin campos", async () => {
    const entries = await capturing(() => {
        runAfterCommitHook(() => {
            throw new Error(SECRET);
        });
    });
    assert.deepEqual(entries.map(shape), [["error", "after_commit_hook_failed", []]]);
    assert.ok(!entries[0].line.includes(SECRET));
});

void test("R6: observer_failed lleva el nombre del observador y la clase del error", async () => {
    class BrokenObserver {
        onSettlementChanged(): void {
            throw new TypeError(SECRET);
        }
    }
    const publisher = new SettlementEventPublisher();
    publisher.subscribe(new BrokenObserver());
    const entries = await capturing(() => {
        publisher.publish({
            historyEntryId: "h",
            settlementId: "s",
            groupId: "g",
            fromStatus: null,
            toStatus: "CALCULATED_PENDING" as never,
        });
    });
    assert.deepEqual(entries.map(shape), [["error", "observer_failed", ["name", "error"]]]);
    assert.equal(entries[0].json.name, "BrokenObserver");
    assert.equal(entries[0].json.error, "TypeError");
    assert.ok(!entries[0].line.includes(SECRET));
});

void test("R6: realtime_warning distingue la entrega de la publicacion y no lleva el mensaje", async () => {
    const hub = new RealtimeHub({
        find: () => Promise.resolve(null),
        findByGroup: () => Promise.reject(new Error(SECRET)),
    });
    hub.add({
        userId: "u1",
        tokenId: "t1",
        send: () => {
            throw new Error(SECRET);
        },
        close: () => undefined,
    });
    const message = { type: "expense.created", payload: { secret: SECRET } } as never;
    const entries = await capturing(async () => {
        await hub.publish({ kind: "user", userId: "u1" }, message);
        await hub.publish({ kind: "group", groupId: "g1" }, message);
    });
    assert.deepEqual(entries.map(shape), [
        ["warn", "realtime_warning", ["what", "type"]],
        ["warn", "realtime_warning", ["what", "type"]],
    ]);
    assert.deepEqual(
        entries.map((entry) => entry.json.what),
        ["delivery_failed", "publish_failed"],
    );
    assert.ok(entries.every((entry) => !entry.line.includes(SECRET)));
});

void test("R6: projection_failed lleva el motivo y la sequence, sin datos del evento", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const projection = failingProjection(repos.householdProjectionRepository);
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection,
        unitOfWork: repos.unitOfWork,
    });
    await appendExpense(repos, { id: uid(10), amountInCents: 12345, description: SECRET });
    projection.failAtUpsert = 1;
    const entries = await capturing(async () => {
        await assert.rejects(() => runner.catchUp());
    });
    assert.deepEqual(entries.map(shape), [["error", "projection_failed", ["reason", "sequence"]]]);
    assert.equal(entries[0].json.reason, "store_error");
    assert.ok(!/12345|SECRETSENTINEL/.test(entries[0].line));
});

void test("R6: reconcile_swept y reconcile_sweep_failed salen con el barrido y los contadores", async () => {
    const clock = new FakeClock();
    let fail = false;
    const reconciler = new NotificationReconciler({
        run: () =>
            fail
                ? Promise.reject(new RangeError(SECRET))
                : Promise.resolve({ found: 2, enqueued: 1, duplicates: 1, failed: 0 }),
        intervalMs: 1000,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        label: "cutoffs",
    });
    const entries = await capturing(async () => {
        reconciler.start();
        await new Promise((resolve) => setImmediate(resolve));
        fail = true;
        clock.advanceBy(1000);
        await new Promise((resolve) => setImmediate(resolve));
        await reconciler.stop();
    });
    assert.deepEqual(entries.map(shape), [
        ["info", "reconcile_swept", ["sweep", "found", "enqueued", "duplicates", "failed"]],
        ["error", "reconcile_sweep_failed", ["sweep", "error"]],
    ]);
    assert.deepEqual(
        [entries[0].json.sweep, entries[0].json.found, entries[1].json.error],
        ["cutoffs", 2, "RangeError"],
    );
    assert.ok(entries.every((entry) => !entry.line.includes(SECRET)));
});

class FakeRedis extends EventEmitter {
    status = "wait";
    connect = () => Promise.resolve();
    ping = () => Promise.resolve("PONG");
    eval = () => Promise.resolve(null);
    quit = () => Promise.resolve("OK");
    disconnect = () => undefined;
}

void test("R6: redis_unavailable y redis_recovered salen una vez y sin la URL", async () => {
    const client = new FakeRedis();
    const url = `redis://user:${SECRET}@cache.internal:6379`;
    const handle = createRedisConnection(
        { enabled: true, url, connectTimeoutMs: 1000, commandTimeoutMs: 50 },
        { createClient: () => client },
    );
    const entries = await capturing(() => {
        handle.get();
        for (let i = 0; i < 3; i += 1) {
            client.emit("error", Object.assign(new Error(`connect ${url}`), { code: "ECONNREFUSED" }));
        }
        client.emit("ready");
    });
    assert.deepEqual(entries.map(shape), [
        ["warn", "redis_unavailable", ["code"]],
        ["info", "redis_recovered", []],
    ]);
    assert.equal(entries[0].json.code, "ECONNREFUSED");
    assert.ok(entries.every((entry) => !entry.line.includes(SECRET) && !entry.line.includes("cache.internal")));
});

void test("R6: cache_fallback, login_store_fallback y queue_runtime_warning suben y bajan con su estado", async () => {
    const clock = manualClock();
    const redisCache = new FakeRedisCache();
    const cache = new FallbackCacheStore({
        primary: new RedisCacheStore(redisCache),
        fallback: new MemoryCacheStore({ maxEntries: 10, memoryTtlMs: 30_000, clock: () => redisCache.now }),
        isPrimaryUp: () => redisCache.state() === "up",
        now: () => redisCache.now,
    });
    const redisLogin = fakeRedis(clock);
    const login = new FallbackLoginAttemptStore({
        primary: new RedisLoginAttemptStore(redisLogin),
        fallback: new MemoryLoginAttemptStore(clock.now),
        isPrimaryUp: () => redisLogin.state() === "up",
    });
    const watcher = new ConnectionWatcher();
    const entries = await capturing(async () => {
        redisCache.failure = new Error(`eval ${SECRET}`);
        await cache.token("cat", 1000);
        redisCache.failure = undefined;
        redisCache.advance(PRIMARY_RETRY_COOLDOWN_MS);
        await cache.token("cat", 1000);
        redisLogin.up = false;
        await login.increment("auth:login:u:x", 1000);
        redisLogin.up = true;
        await login.read("auth:login:u:x");
        watcher.down(Object.assign(new Error(SECRET), { code: "ECONNREFUSED" }));
        watcher.up();
    });
    assert.deepEqual(
        entries.map((entry) => [entry.level, entry.json.event, entry.json.state, entry.json.code]),
        [
            ["warn", "cache_fallback", "degraded", undefined],
            ["info", "cache_fallback", "recovered", undefined],
            ["warn", "login_store_fallback", "degraded", undefined],
            ["info", "login_store_fallback", "recovered", undefined],
            ["warn", "queue_runtime_warning", "unavailable", "ECONNREFUSED"],
            ["info", "queue_runtime_warning", "recovered", undefined],
        ],
    );
    assert.ok(entries.every((entry) => !entry.line.includes(SECRET)));
});

void test("R6: transaction_retry y rollback_failed salen con attempt y sin la causa", async () => {
    let attempts = 0;
    const dataSource = {
        createQueryRunner: () => {
            const runner = {
                isTransactionActive: false,
                manager: {},
                connect: () => Promise.resolve(),
                startTransaction: () => {
                    runner.isTransactionActive = true;
                    return Promise.resolve();
                },
                commitTransaction: () => Promise.resolve(),
                rollbackTransaction: () => Promise.reject(new Error(SECRET)),
                release: () => Promise.resolve(),
            };
            return runner;
        },
    } as unknown as DataSource;
    const unitOfWork = new PostgresUnitOfWork(dataSource, new TransactionContext(dataSource), {
        sleep: () => Promise.resolve(),
    });
    const entries = await capturing(async () => {
        await unitOfWork.run(() => {
            attempts += 1;
            if (attempts === 1) throw new SerializationFailureError("conflicto", { cause: { sqlState: "40001" } });
            return Promise.resolve();
        });
    });
    assert.deepEqual(entries.map(shape), [
        ["error", "rollback_failed", []],
        ["warn", "transaction_retry", ["attempt"]],
    ]);
    assert.equal(entries[1].json.attempt, 1);
    assert.ok(entries.every((entry) => !entry.line.includes(SECRET)));
});

void test("R7: el catalogo incluye los eventos operativos con nombres en snake_case sin duplicados", () => {
    const operational = [
        "server_started",
        "server_stopping",
        "server_closed",
        "shutdown_step_failed",
        "server_startup_failed",
        "worker_startup_failed",
        "server_warning",
        "worker_started",
        "worker_refused",
        "domain_event_handler_failed",
        "after_commit_hook_failed",
        "transaction_retry",
        "rollback_failed",
        "projection_failed",
        "realtime_warning",
        "observer_failed",
        "notification_enqueue_failed",
        "reconcile_swept",
        "redis_unavailable",
        "redis_recovered",
        "cache_fallback",
        "login_store_fallback",
        "queue_worker_warning",
        "queue_runtime_warning",
        "process_uncaught_exception",
        "process_unhandled_rejection",
        "health_database_down",
        "health_database_recovered",
    ];
    for (const event of operational) assert.ok((LOG_EVENTS as readonly string[]).includes(event), event);
    assert.equal(new Set(LOG_EVENTS).size, LOG_EVENTS.length);
    for (const event of LOG_EVENTS) assert.match(event, /^[a-z]+(_[a-z]+)*$/);
});
