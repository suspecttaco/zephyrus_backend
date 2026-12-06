import type { EnqueueOptions, JobData, JobQueue } from "./job-queue.js";

export type EnqueueFailureLog = (name: string, error: unknown) => void;

export type EnqueueOutcome = "enqueued" | "duplicate" | "failed";

// Nunca lanza y nunca espera más de timeoutMs: el resultado dice si el trabajo quedó en la cola, ya estaba o falló.
export async function tryEnqueue(
    queue: JobQueue,
    name: string,
    data: JobData,
    log: EnqueueFailureLog,
    timeoutMs: number,
    options: EnqueueOptions = {},
): Promise<EnqueueOutcome> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => {
            resolve("timeout");
        }, timeoutMs);
    });
    // Un enqueue que expira puede rechazar más tarde: se absorbe para no generar unhandledRejection.
    const attempt = (async (): Promise<EnqueueOutcome> => {
        try {
            const receipt = await queue.enqueue(name, data, options);
            return receipt.duplicate ? "duplicate" : "enqueued";
        } catch (error) {
            safeLog(log, name, error);
            return "failed";
        }
    })();
    try {
        const outcome = await Promise.race([attempt, timeout]);
        if (outcome === "timeout") {
            safeLog(log, name, new Error("enqueue timed out"));
            return "failed";
        }
        return outcome;
    } finally {
        clearTimeout(timer);
    }
}

export async function enqueueBestEffort(
    queue: JobQueue,
    name: string,
    data: JobData,
    log: EnqueueFailureLog,
    timeoutMs: number,
    options: EnqueueOptions = {},
): Promise<void> {
    await tryEnqueue(queue, name, data, log, timeoutMs, options);
}

function safeLog(log: EnqueueFailureLog, name: string, error: unknown): void {
    try {
        log(name, error);
    } catch {
        return;
    }
}
