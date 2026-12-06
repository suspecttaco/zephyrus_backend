import { after, test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import type { ComputePool } from "../../src/application/compute-pool.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import { startTestApp } from "../helpers.js";
import { bigData } from "../support/export-data.js";
import { measureUntil } from "../support/timing-retry.js";

const HEALTH_THRESHOLD_MS = 250;
const TICK_MS = 10;
const ROWS = 5000;
const data = bigData(ROWS);

async function waitUntilActive(pool: ComputePool): Promise<void> {
    const deadline = Date.now() + 5000;
    while (pool.stats().activeTasks !== 1) {
        if (Date.now() > deadline) throw new Error("task never became active");
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
}

async function measure(pool: ComputePool) {
    const app = await startTestApp({ requestLogging: false, health: { compute: () => pool.stats() } });
    try {
        let last = performance.now();
        let maxGap = 0;
        const timer = setInterval(() => {
            const now = performance.now();
            maxGap = Math.max(maxGap, now - last - TICK_MS);
            last = now;
        }, TICK_MS);
        const taskStart = performance.now();
        const running = pool.run("reports.export-csv", data);
        await waitUntilActive(pool);
        const healthStart = performance.now();
        const response = await fetch(`${app.baseURL}/api/v1/health`);
        const healthMs = performance.now() - healthStart;
        const { bytes } = await running;
        clearInterval(timer);
        return {
            status: response.status,
            healthMs,
            maxLoopGapMs: maxGap,
            taskMs: performance.now() - taskStart,
            bytes,
        };
    } finally {
        await app.close();
    }
}

const workers = new WorkerPoolComputePool({
    driver: "workerpool",
    minWorkers: 1,
    maxWorkers: 1,
    queueMax: 2,
    taskTimeoutMs: 60_000,
    shutdownTimeoutMs: 1000,
});
after(() => workers.close());

// Generar 5 000 filas de texto cuesta milisegundos, así que no se exige contraste con inline (a diferencia de xlsx y pdf).
void test(`R7/RNF02: con workerpool /health y el Event Loop responden bajo el umbral mientras se genera el CSV de ${String(ROWS)} filas`, async (t) => {
    await workers.run("reports.export-csv", data);
    const result = await measureUntil(
        () => measure(workers),
        (measured) => measured.healthMs < HEALTH_THRESHOLD_MS && measured.maxLoopGapMs < HEALTH_THRESHOLD_MS,
    );
    t.diagnostic(
        `csv workerpool: health ${result.healthMs.toFixed(1)} ms, retraso max ${result.maxLoopGapMs.toFixed(1)} ms, tarea ${result.taskMs.toFixed(1)} ms, ${String(result.bytes.length)} bytes`,
    );
    assert.equal(result.status, 200);
    assert.ok(result.bytes.length > 100_000);
    assert.ok(result.healthMs < HEALTH_THRESHOLD_MS, `health tardó ${String(result.healthMs)} ms`);
    assert.ok(result.maxLoopGapMs < HEALTH_THRESHOLD_MS, `retraso del event loop ${String(result.maxLoopGapMs)} ms`);
});
