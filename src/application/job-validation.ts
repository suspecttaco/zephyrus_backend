import { InvalidJobError, type EnqueueOptions, type JobData } from "./job-queue.js";

const MAX_NAME_LENGTH = 100;

export function assertEnqueueable(name: string, data: JobData, options: EnqueueOptions, maxBytes: number): void {
    if (name === "" || name.length > MAX_NAME_LENGTH) {
        throw new InvalidJobError(`job name must have between 1 and ${String(MAX_NAME_LENGTH)} characters`);
    }
    const { jobId, delayMs } = options;
    // BullMQ usa ":" como separador de claves y reserva los ids enteros para los autogenerados.
    if (jobId !== undefined && (jobId === "" || jobId.includes(":") || /^\d+$/.test(jobId))) {
        throw new InvalidJobError("jobId must be non-empty, not an integer and must not contain ':'");
    }
    if (delayMs !== undefined && (!Number.isSafeInteger(delayMs) || delayMs < 0)) {
        throw new InvalidJobError("delayMs must be a non-negative integer");
    }
    const json = serialize(data);
    if (json === undefined) throw new InvalidJobError("job data is not serializable to JSON");
    if (Buffer.byteLength(json, "utf8") > maxBytes) {
        throw new InvalidJobError(`job data exceeds ${String(maxBytes)} bytes`);
    }
}

function serialize(data: unknown): string | undefined {
    try {
        const json: string | undefined = JSON.stringify(data);
        return json;
    } catch {
        return undefined;
    }
}
