import { performance } from "node:perf_hooks";
import type { ComputePool } from "../../src/application/compute-pool.js";
import { cpuBurn } from "../../src/application/compute/cpu-burn.js";
import { startTestApp } from "../helpers.js";

export const TARGET_BURN_MS = 1600;
const CALIBRATION_ITERATIONS = 2_000_000;
const TICK_MS = 10;

export interface Rnf02Measurement {
    healthStatus: number;
    healthMs: number;
    maxLoopGapMs: number;
    taskMs: number;
}

// La velocidad de la máquina varía: se calibran las iteraciones para que la tarea dure ~TARGET_BURN_MS. Se toma la
// muestra más rápida de varias: bajo carga una muestra lenta subestimaría la velocidad y la tarea real duraría menos.
export function calibrateIterations(): number {
    let fastest = Number.POSITIVE_INFINITY;
    for (let sample = 0; sample < 3; sample += 1) {
        const start = performance.now();
        cpuBurn({ iterations: CALIBRATION_ITERATIONS });
        fastest = Math.min(fastest, performance.now() - start);
    }
    const perMs = CALIBRATION_ITERATIONS / Math.max(fastest, 1);
    return Math.ceil(perMs * TARGET_BURN_MS);
}

function trackLoopGap(): () => number {
    let last = performance.now();
    let max = 0;
    const timer = setInterval(() => {
        const now = performance.now();
        max = Math.max(max, now - last - TICK_MS);
        last = now;
    }, TICK_MS);
    return () => {
        clearInterval(timer);
        return max;
    };
}

async function waitUntilActive(pool: ComputePool): Promise<void> {
    const deadline = Date.now() + 5000;
    while (pool.stats().activeTasks !== 1) {
        if (Date.now() > deadline) throw new Error("task never became active");
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
}

// workerpool: la tarea ya está en un hilo cuando se mide la petición. inline: la petición se emite y la tarea
// ocupa el hilo principal antes de que el servidor pueda atenderla.
export async function measureHealthDuringBurn(pool: ComputePool, iterations: number): Promise<Rnf02Measurement> {
    const app = await startTestApp({ requestLogging: false, health: { compute: () => pool.stats() } });
    try {
        const stopTracking = trackLoopGap();
        const taskStart = performance.now();
        let task: Promise<unknown>;
        let healthStart: number;
        let request: Promise<{ status: number; endedAt: number }>;
        const ping = async (): Promise<{ status: number; endedAt: number }> => {
            const response = await fetch(`${app.baseURL}/api/v1/health`);
            return { status: response.status, endedAt: performance.now() };
        };
        if (pool.driver === "workerpool") {
            task = pool.run("diagnostic.cpu-burn", { iterations });
            await waitUntilActive(pool);
            healthStart = performance.now();
            request = ping();
        } else {
            healthStart = performance.now();
            request = ping();
            task = pool.run("diagnostic.cpu-burn", { iterations });
        }
        const health = await request;
        await task;
        const taskMs = performance.now() - taskStart;
        return {
            healthStatus: health.status,
            healthMs: health.endedAt - healthStart,
            maxLoopGapMs: stopTracking(),
            taskMs,
        };
    } finally {
        await app.close();
    }
}
