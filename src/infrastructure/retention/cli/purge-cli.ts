import { RunDataRetention } from "../../../application/data-retention.js";
import { createLogger } from "../../../application/logging/logger.js";
import { loadRedisConfig } from "../../connections/redis-config.js";
import { describeFailure } from "../../describe-failure.js";
import { loadPersistenceConfig } from "../../persistence-config.js";
import { createPersistence } from "../../persistence.js";
import { createQueueRuntime } from "../../queue/create-queue-runtime.js";
import { loadQueueConfig } from "../../queue/queue-config.js";

export interface DataPurgeCliIo {
    out: (line: string) => void;
    err: (line: string) => void;
}

export interface DataPurgeCliDeps {
    createPersistence: typeof createPersistence;
    createQueueRuntime: typeof createQueueRuntime;
    now: () => Date;
}

const REAL_DEPS: DataPurgeCliDeps = { createPersistence, createQueueRuntime, now: () => new Date() };
const LABEL = "data:purge";
const USAGE = "usage: data:purge [-- --dry-run]";
const QUEUE_TIMEOUT_MS = 2000;

// `npm run data:purge --dry-run`, sin `--`, no pasa la opción: npm la deja solo en el entorno.
function npmSwallowedDryRun(env: NodeJS.ProcessEnv): boolean {
    return Object.entries(env).some(
        ([name, value]) => /^npm_config_dry([_-]?run)?$/i.test(name) && value !== "" && value !== "false",
    );
}

export async function runDataPurgeCli(
    argv: string[],
    env: NodeJS.ProcessEnv,
    io: DataPurgeCliIo,
    deps: DataPurgeCliDeps = REAL_DEPS,
): Promise<number> {
    // Un argumento mal escrito no puede acabar en un borrado real.
    if (argv.some((argument) => argument !== "--dry-run")) {
        io.err(USAGE);
        return 1;
    }
    const dryRun = argv.length > 0 || npmSwallowedDryRun(env);
    let config;
    let redisConfig;
    let queueConfig;
    try {
        config = loadPersistenceConfig(env);
        redisConfig = loadRedisConfig(env);
        queueConfig = loadQueueConfig(env, redisConfig);
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    }
    if (config.driver === "memory") {
        io.err(
            `${LABEL}: PERSISTENCE_DRIVER resolves to memory: there is no stored data. Set PERSISTENCE_DRIVER=postgres.`,
        );
        return 1;
    }
    let persistence;
    try {
        persistence = await deps.createPersistence(config);
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    }
    // Sin Redis no hay cola muerta que alcanzar desde otro proceso.
    const runtime =
        queueConfig.driver === "redis"
            ? deps.createQueueRuntime({
                  config: {
                      ...queueConfig,
                      enqueueTimeoutMs: Math.max(queueConfig.enqueueTimeoutMs, QUEUE_TIMEOUT_MS),
                  },
                  redisConfig,
                  log: () => undefined,
              })
            : undefined;
    try {
        const quiet = createLogger({ level: "silent" });
        const report = await new RunDataRetention(persistence.dataRetentionRepository, runtime?.queue, quiet).execute({
            now: deps.now(),
            dryRun,
        });
        io.out(
            JSON.stringify({
                command: LABEL,
                dryRun,
                [dryRun ? "wouldDelete" : "deleted"]: report.categories,
                failed: report.failed,
                databaseBytes: report.databaseBytes,
                ...(dryRun ? { tables: report.tables } : {}),
            }),
        );
        return report.failed.length === 0 ? 0 : 1;
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    } finally {
        await runtime?.close().catch(() => undefined);
        await persistence.close().catch(() => undefined);
    }
}
