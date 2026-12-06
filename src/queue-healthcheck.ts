import { describeFailure } from "./infrastructure/describe-failure.js";
import { loadRedisConfig } from "./infrastructure/connections/redis-config.js";
import { createQueueRuntime } from "./infrastructure/queue/create-queue-runtime.js";
import { loadQueueConfig } from "./infrastructure/queue/queue-config.js";

const TIMEOUT_MS = 2000;

async function check(): Promise<boolean> {
    const redisConfig = loadRedisConfig(process.env);
    const config = loadQueueConfig(process.env, redisConfig);
    if (config.driver === "memory") {
        console.error("[queue-healthcheck] QUEUE_DRIVER resolves to memory: there is no shared queue to probe");
        return false;
    }
    const runtime = createQueueRuntime({
        config: { ...config, enqueueTimeoutMs: TIMEOUT_MS },
        redisConfig,
        log: () => undefined,
    });
    try {
        return (await runtime.queue.stats()).workers >= 1;
    } finally {
        await runtime.close();
    }
}

const watchdog = setTimeout(() => {
    process.exit(1);
}, TIMEOUT_MS + 500);
watchdog.unref();

check()
    .then((healthy) => {
        process.exit(healthy ? 0 : 1);
    })
    .catch((error: unknown) => {
        console.error("[queue-healthcheck] failed:", describeFailure(error));
        process.exit(1);
    });
