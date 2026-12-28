export type JsonValue = string | number | boolean | null | JsonValue[] | JobData;
// Interfaz y no alias: un alias recursivo sobre Record es circular para TypeScript.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface JobData extends Record<string, JsonValue> {}

export interface EnqueueOptions {
    jobId?: string;
    delayMs?: number;
    // Al completarse no se conserva el trabajo y su jobId queda libre; pendiente, en curso o en DLQ sigue deduplicando.
    releaseOnComplete?: boolean;
}

export interface EnqueueReceipt {
    id: string;
    duplicate: boolean;
}

export interface JobContext {
    readonly id: string;
    readonly name: string;
    readonly data: Readonly<JobData>;
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly enqueuedAt: Date;
}

export type JobResult = { outcome: "ack" } | { outcome: "nack"; reason: string; retry: boolean };

export const ack = (): JobResult => ({ outcome: "ack" });

export function nack(reason: string, options: { retry?: boolean } = {}): JobResult {
    return { outcome: "nack", reason, retry: options.retry ?? true };
}

export type JobHandler = (job: JobContext) => Promise<JobResult>;

export interface QueueStats {
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
    deadLettered: number;
    workers: number;
}

export interface DeadLetter {
    id: string;
    name: string;
    data: JobData;
    reason: string;
    attempts: number;
    enqueuedAt: Date;
    failedAt: Date;
}

export interface Page {
    limit?: number;
    offset?: number;
}

export const MAX_DEAD_LETTER_PAGE = 100;

export interface JobQueue {
    readonly driver: "redis" | "memory";
    enqueue(name: string, data: JobData, options?: EnqueueOptions): Promise<EnqueueReceipt>;
    stats(): Promise<QueueStats>;
    deadLetters(page?: Page): Promise<DeadLetter[]>;
    retryDeadLetter(id: string): Promise<boolean>;
    discardDeadLetter(id: string): Promise<boolean>;
    // Descarta las entradas más antiguas que fallaron antes de `before`, como mucho `limit`.
    purgeDeadLetters(before: Date, limit: number): Promise<number>;
    close(): Promise<void>;
}

export interface JobWorker {
    register(name: string, handler: JobHandler): void;
    start(): Promise<void>;
    stop(): Promise<void>;
}

export class QueueUnavailableError extends Error {
    constructor(message = "job queue is unavailable") {
        super(message);
        this.name = "QueueUnavailableError";
    }
}

export class InvalidJobError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InvalidJobError";
    }
}

export const MAX_REASON_LENGTH = 500;

export function sanitizeReason(reason: unknown): string {
    const text =
        reason instanceof Error ? `${reason.name}: ${reason.message}` : typeof reason === "string" ? reason : "error";
    // Sin saltos de línea: el motivo acaba en registros y en la salida de la CLI.
    return text.replace(/\s+/g, " ").trim().slice(0, MAX_REASON_LENGTH);
}

export function pageBounds(page: Page = {}): { limit: number; offset: number } {
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? MAX_DEAD_LETTER_PAGE), 1), MAX_DEAD_LETTER_PAGE);
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0);
    return { limit, offset };
}
