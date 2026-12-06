import type { ComputePoolStats } from "./compute-pool.js";
import type { QueueStats } from "./job-queue.js";

export type ServiceState = "up" | "down" | "disabled";

export type CacheState = "up" | "degraded" | "disabled";

export type QueueState = "up" | "degraded" | "down" | "disabled";

export type ComputeState = "up" | "degraded" | "disabled";

export type QueueSnapshot = QueueStats & { driver: "redis" | "memory" };

export interface ServiceHealth {
    database: ServiceState;
    redis: ServiceState;
    cache: CacheState;
    queue: QueueState;
    compute: ComputeState;
}

export interface ServicesReport {
    services: ServiceHealth;
    queue: QueueSnapshot | null;
    compute: ComputePoolStats | null;
}

export type Probe = () => Promise<void>;

export interface HealthProbes {
    database?: Probe;
    redis?: Probe;
    cache?: () => CacheState;
    queue?: () => Promise<QueueSnapshot>;
    compute?: () => ComputePoolStats;
}

export const HEALTH_PROBE_TIMEOUT_MS = 300;

async function runWithTimeout<T>(run: () => Promise<T>, timeoutMs: number): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            resolve(undefined);
        }, timeoutMs);
    });
    // Un sondeo que expira puede rechazar más tarde: se absorbe para no generar unhandledRejection.
    const attempt = (async (): Promise<T | undefined> => {
        try {
            return await run();
        } catch {
            return undefined;
        }
    })();
    try {
        return await Promise.race([attempt, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function runProbe(probe: Probe | undefined, timeoutMs: number): Promise<ServiceState> {
    if (probe === undefined) return "disabled";
    const outcome = await runWithTimeout(async () => {
        await probe();
        return "up" as const;
    }, timeoutMs);
    return outcome ?? "down";
}

async function runQueueProbe(
    probe: HealthProbes["queue"],
    timeoutMs: number,
): Promise<{ state: QueueState; snapshot: QueueSnapshot | null }> {
    if (probe === undefined) return { state: "disabled", snapshot: null };
    const snapshot = await runWithTimeout(probe, timeoutMs);
    if (snapshot === undefined) return { state: "down", snapshot: null };
    return { state: snapshot.driver === "memory" ? "degraded" : "up", snapshot };
}

// Un pool caído no cambia el estado general: el API sigue sirviendo hasta que un caso de uso dependa del cómputo.
function readCompute(probe: HealthProbes["compute"]): { state: ComputeState; stats: ComputePoolStats | null } {
    if (probe === undefined) return { state: "disabled", stats: null };
    try {
        const stats = pickComputeStats(probe());
        return { state: stats.driver === "inline" ? "degraded" : "up", stats };
    } catch {
        return { state: "degraded", stats: null };
    }
}

export async function checkServices(
    probes: HealthProbes,
    options: { timeoutMs?: number } = {},
): Promise<ServicesReport> {
    const timeoutMs = options.timeoutMs ?? HEALTH_PROBE_TIMEOUT_MS;
    const [database, redis, queue] = await Promise.all([
        runProbe(probes.database, timeoutMs),
        runProbe(probes.redis, timeoutMs),
        runQueueProbe(probes.queue, timeoutMs),
    ]);
    const compute = readCompute(probes.compute);
    return {
        services: {
            database,
            redis,
            cache: probes.cache?.() ?? "disabled",
            queue: queue.state,
            compute: compute.state,
        },
        queue: queue.snapshot === null ? null : pickSnapshot(queue.snapshot),
        compute: compute.stats,
    };
}

// Lista blanca de campos: el sondeo nunca puede filtrar nada más al cuerpo de la respuesta.
function pickSnapshot(snapshot: QueueSnapshot): QueueSnapshot {
    const { driver, waiting, active, delayed, failed, deadLettered, workers } = snapshot;
    return { driver, waiting, active, delayed, failed, deadLettered, workers };
}

function pickComputeStats(stats: ComputePoolStats): ComputePoolStats {
    const { driver, totalWorkers, busyWorkers, idleWorkers, pendingTasks, activeTasks } = stats;
    return { driver, totalWorkers, busyWorkers, idleWorkers, pendingTasks, activeTasks };
}
