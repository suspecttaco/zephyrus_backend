import type { JobQueue, JobWorker } from "../../application/job-queue.js";
import { log } from "../../application/logging/logger.js";
import { describeFailure } from "../describe-failure.js";
import { loadRedisConfig } from "../connections/redis-config.js";
import { loadPersistenceConfig } from "../persistence-config.js";
import type { PersistenceConfig } from "../persistence-config.js";
import { createPersistence } from "../persistence.js";
import type { Persistence } from "../persistence.js";
import { installProcessHandlers } from "../process-handlers.js";
import { createShutdown } from "../shutdown.js";
import { workerShutdownSteps } from "../shutdown-steps.js";
import { createQueueRuntime } from "./create-queue-runtime.js";
import { loadQueueConfig } from "./queue-config.js";
import type { QueueConfig } from "./queue-config.js";

const FORCED_EXIT_MARGIN_MS = 2000;

export interface WorkerBackground {
    start(): void;
    stop(): Promise<void>;
}

export interface WorkerBootstrapContext<C> {
    persistence: Persistence;
    queue: JobQueue;
    queueConfig: QueueConfig;
    config: C;
    env: NodeJS.ProcessEnv;
}

// Worker sin persistencia (soporte de pruebas de la cola): solo registra handlers.
export interface PlainWorkerOptions {
    register: (worker: JobWorker) => void;
    env?: NodeJS.ProcessEnv;
}

// Worker con persistencia: carga la configuración propia antes de abrir la base y recibe repositorios ya creados.
export interface PersistentWorkerOptions<C> {
    loadConfig: (env: NodeJS.ProcessEnv) => C;
    bootstrap: (context: WorkerBootstrapContext<C>) => {
        register: (worker: JobWorker) => void;
        background?: WorkerBackground;
    };
    env?: NodeJS.ProcessEnv;
}

export type WorkerProcessOptions<C = never> = PlainWorkerOptions | PersistentWorkerOptions<C>;

const REFUSAL_HINTS = {
    queue_driver_memory:
        "QUEUE_DRIVER resolves to memory: there is nothing to consume outside this process. Set REDIS_URL (and QUEUE_DRIVER=redis) to run a standalone worker.",
    persistence_driver_memory:
        "PERSISTENCE_DRIVER resolves to memory: a standalone worker shares no state with the API. Set PERSISTENCE_DRIVER=postgres and DATABASE_URL.",
} as const;

function refuse(reason: keyof typeof REFUSAL_HINTS): never {
    log.error("worker_refused", { reason, message: REFUSAL_HINTS[reason] });
    process.exit(1);
}

export async function runWorker<C>(options: WorkerProcessOptions<C>): Promise<void> {
    const env = options.env ?? process.env;
    const redisConfig = loadRedisConfig(env);
    const config = loadQueueConfig(env, redisConfig);
    if (config.driver === "memory") {
        refuse("queue_driver_memory");
    }

    let persistenceConfig: PersistenceConfig | undefined;
    let extraConfig: C | undefined;
    if ("bootstrap" in options) {
        persistenceConfig = loadPersistenceConfig(env);
        if (persistenceConfig.driver === "memory") {
            refuse("persistence_driver_memory");
        }
        extraConfig = options.loadConfig(env);
    }
    // La base se abre solo cuando toda la configuración ya es válida.
    const persistence = persistenceConfig ? await createPersistence(persistenceConfig) : undefined;

    const runtime = createQueueRuntime({ config, redisConfig });
    const worker = runtime.createWorker();
    let background: WorkerBackground | undefined;
    if ("bootstrap" in options && persistence) {
        const wiring = options.bootstrap({
            persistence,
            queue: runtime.queue,
            queueConfig: config,
            config: extraConfig as C,
            env,
        });
        wiring.register(worker);
        background = wiring.background;
    } else if ("register" in options) {
        options.register(worker);
    }
    // start() no espera a Redis: si esta caido el worker avisa y reintenta con espera creciente.
    await worker.start();
    background?.start();
    log.info("worker_started", { queue: config.name, concurrency: config.concurrency, pid: process.pid });

    const shutdown = createShutdown({
        label: "worker",
        forcedExitMs: config.shutdownTimeoutMs + FORCED_EXIT_MARGIN_MS,
        steps: workerShutdownSteps({ background, worker, queue: runtime, persistence }),
        exit: (code) => process.exit(code),
        describe: describeFailure,
    });
    installProcessHandlers({ shutdown, exit: (code) => process.exit(code) });
    process.on("SIGTERM", () => {
        void shutdown("SIGTERM");
    });
    process.on("SIGINT", () => {
        void shutdown("SIGINT");
    });
}

export function runWorkerOrExit<C = never>(options: WorkerProcessOptions<C>): void {
    runWorker(options).catch((error: unknown) => {
        log.error("worker_startup_failed", { error: describeFailure(error) });
        process.exit(1);
    });
}
