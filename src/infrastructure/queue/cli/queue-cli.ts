import type { DeadLetter } from "../../../application/job-queue.js";
import { loadRedisConfig } from "../../connections/redis-config.js";
import { describeFailure } from "../../describe-failure.js";
import { createQueueRuntime } from "../create-queue-runtime.js";
import { loadQueueConfig } from "../queue-config.js";

const USAGE = "usage: queue:dlq -- list [--with-data] | retry <id> | discard <id> | stats";
const CLI_TIMEOUT_MS = 2000;

export interface CliIo {
    out: (line: string) => void;
    err: (line: string) => void;
}

function project(letter: DeadLetter, withData: boolean): Record<string, unknown> {
    return {
        id: letter.id,
        name: letter.name,
        reason: letter.reason,
        attempts: letter.attempts,
        enqueuedAt: letter.enqueuedAt.toISOString(),
        failedAt: letter.failedAt.toISOString(),
        ...(withData ? { data: letter.data } : {}),
    };
}

export async function runQueueCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo): Promise<number> {
    const flags = argv.filter((argument) => argument.startsWith("--"));
    const positional: (string | undefined)[] = argv.filter((argument) => !argument.startsWith("--"));
    const [command, id, ...extra] = positional;
    const withData = flags.includes("--with-data");
    const knownFlags = flags.every((flag) => flag === "--with-data");
    const needsId = command === "retry" || command === "discard";
    const valid =
        knownFlags &&
        extra.length === 0 &&
        (needsId ? id !== undefined && !withData : (command === "list" || command === "stats") && id === undefined) &&
        (withData ? command === "list" : true);
    if (!valid) {
        io.err(USAGE);
        return 1;
    }

    let redisConfig;
    let config;
    try {
        redisConfig = loadRedisConfig(env);
        config = loadQueueConfig(env, redisConfig);
    } catch (error) {
        io.err(`queue:dlq: ${describeFailure(error)}`);
        return 1;
    }
    if (config.driver === "memory") {
        io.err("queue:dlq: QUEUE_DRIVER resolves to memory: the dead letter queue lives in Redis. Set REDIS_URL.");
        return 1;
    }

    const runtime = createQueueRuntime({
        config: { ...config, enqueueTimeoutMs: Math.max(config.enqueueTimeoutMs, CLI_TIMEOUT_MS) },
        redisConfig,
        log: () => undefined,
    });
    try {
        const { queue } = runtime;
        if (command === "stats") {
            io.out(JSON.stringify(await queue.stats()));
            return 0;
        }
        if (command === "list") {
            io.out(JSON.stringify((await queue.deadLetters()).map((letter) => project(letter, withData))));
            return 0;
        }
        const target = id ?? "";
        const done = command === "retry" ? await queue.retryDeadLetter(target) : await queue.discardDeadLetter(target);
        if (!done) {
            io.err(`queue:dlq: no dead letter with that id`);
            return 2;
        }
        io.out(JSON.stringify({ id: target, [command === "retry" ? "retried" : "discarded"]: true }));
        return 0;
    } catch (error) {
        io.err(`queue:dlq: ${describeFailure(error)}`);
        return 1;
    } finally {
        await runtime.close();
    }
}
