import type { JobContext, JobData } from "../../application/job-queue.js";

function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

export function buildJobContext(source: {
    id: string;
    name: string;
    data: JobData;
    attempt: number;
    maxAttempts: number;
    enqueuedAt: Date;
}): JobContext {
    return Object.freeze({
        id: source.id,
        name: source.name,
        data: deepFreeze(structuredClone(source.data)),
        attempt: source.attempt,
        maxAttempts: source.maxAttempts,
        enqueuedAt: new Date(source.enqueuedAt),
    });
}

export function noHandlerReason(name: string): string {
    return `no handler registered for job "${name.slice(0, 100)}"`;
}
