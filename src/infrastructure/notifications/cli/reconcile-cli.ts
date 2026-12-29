import { loadRedisConfig } from "../../connections/redis-config.js";
import { describeFailure } from "../../describe-failure.js";
import { loadPersistenceConfig } from "../../persistence-config.js";
import { createPersistence } from "../../persistence.js";
import { createQueueRuntime } from "../../queue/create-queue-runtime.js";
import { loadQueueConfig } from "../../queue/queue-config.js";
import { loadNotificationConfig } from "../notification-config.js";
import type { ReconcileReport } from "../../../application/use-cases/notifications/reconcile-notifications.js";
import { PreferencesTimeZoneResolver } from "../../../application/time-zone-resolver.js";
import { createNotificationBackground } from "../notification-runtime.js";

export interface CliIo {
    out: (line: string) => void;
    err: (line: string) => void;
}

// Una sola pasada del barrido de recuperación. Sale 0 aunque haya `failed` (los muestra); solo la configuración
// inválida, una cola o persistencia en memoria, o Redis/base inaccesibles dan 1.
export interface ReconcileCliDeps {
    createPersistence: typeof createPersistence;
    createQueueRuntime: typeof createQueueRuntime;
    now: () => Date;
}

const REAL_DEPS: ReconcileCliDeps = { createPersistence, createQueueRuntime, now: () => new Date() };

export interface SweepCliOptions {
    label: string;
    execute: (background: ReturnType<typeof createNotificationBackground>, now: Date) => Promise<ReconcileReport>;
}

export function runReconcileCli(
    env: NodeJS.ProcessEnv,
    io: CliIo,
    deps: ReconcileCliDeps = REAL_DEPS,
): Promise<number> {
    return runSweepCli(env, io, deps, {
        label: "notifications:reconcile",
        execute: ({ reconcile }, now) => reconcile.execute({ now }),
    });
}

export async function runSweepCli(
    env: NodeJS.ProcessEnv,
    io: CliIo,
    deps: ReconcileCliDeps,
    options: SweepCliOptions,
): Promise<number> {
    let queueConfig;
    let redisConfig;
    let notificationConfig;
    let persistenceConfig;
    try {
        redisConfig = loadRedisConfig(env);
        queueConfig = loadQueueConfig(env, redisConfig);
        notificationConfig = loadNotificationConfig(env);
        persistenceConfig = loadPersistenceConfig(env);
    } catch (error) {
        io.err(`${options.label}: ${describeFailure(error)}`);
        return 1;
    }
    if (queueConfig.driver === "memory") {
        io.err(`${options.label}: QUEUE_DRIVER resolves to memory: there is no shared queue. Set REDIS_URL.`);
        return 1;
    }
    if (persistenceConfig.driver === "memory") {
        io.err(
            `${options.label}: PERSISTENCE_DRIVER resolves to memory: there is no shared history. Set PERSISTENCE_DRIVER=postgres.`,
        );
        return 1;
    }

    let persistence;
    try {
        persistence = await deps.createPersistence(persistenceConfig);
    } catch (error) {
        io.err(`${options.label}: ${describeFailure(error)}`);
        return 1;
    }
    const runtime = deps.createQueueRuntime({ config: queueConfig, redisConfig, log: () => undefined });
    try {
        // Sin Redis cada encolado fallaría y el barrido saldría «bien» con todo en failed: se comprueba antes.
        await runtime.queue.stats();
        const background = createNotificationBackground({
            config: notificationConfig,
            queue: runtime.queue,
            notifications: persistence.notificationRepository,
            accounts: persistence.accountRepository,
            purchases: persistence.installmentPurchaseRepository,
            users: persistence.userRepository,
            preferences: persistence.userPreferencesRepository,
            enqueueTimeoutMs: queueConfig.enqueueTimeoutMs,
            unitOfWork: persistence.unitOfWork,
            zones: new PreferencesTimeZoneResolver(persistence.userPreferencesRepository),
            log: () => undefined,
        });
        io.out(JSON.stringify(await options.execute(background, deps.now())));
        return 0;
    } catch (error) {
        io.err(`${options.label}: ${describeFailure(error)}`);
        return 1;
    } finally {
        await runtime.close();
        await persistence.close();
    }
}
