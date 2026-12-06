import { after, test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import type { ComputePool } from "../../src/application/compute-pool.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import { startTestApp } from "../helpers.js";
import { bigData } from "../support/export-data.js";
import { measureUntil } from "../support/timing-retry.js";

// Mismo umbral que N7a: con el hilo libre /health responde en pocos ms.
const HEALTH_THRESHOLD_MS = 250;
const TICK_MS = 10;
const ROWS = 5000;
const FORMATS = ["xlsx", "pdf"] as const;
type Format = (typeof FORMATS)[number];

// El zip del xlsx se comprime en un hilo propio de la librería: inline solo bloquea alrededor de la mitad del coste
// total, así que el contraste del xlsx exige una fracción menor que el del PDF (que sí es todo síncrono).
const MIN_BLOCKED_FRACTION: Record<Format, number> = { xlsx: 0.25, pdf: 0.5 };

const data = bigData(ROWS);
const task = (format: Format) => (format === "xlsx" ? "reports.export-xlsx" : "reports.export-pdf");

interface Measurement {
    healthStatus: number;
    healthMs: number;
    maxLoopGapMs: number;
    taskMs: number;
}

async function waitUntilActive(pool: ComputePool): Promise<void> {
    const deadline = Date.now() + 5000;
    while (pool.stats().activeTasks !== 1) {
        if (Date.now() > deadline) throw new Error("task never became active");
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
}

// Con workerpool la tarea ya está en un hilo cuando se mide la petición; con inline la petición sale y la
// generación ocupa el hilo principal antes de que el servidor pueda atenderla.
async function measure(pool: ComputePool, format: Format): Promise<Measurement> {
    const app = await startTestApp({ requestLogging: false, health: { compute: () => pool.stats() } });
    try {
        let last = performance.now();
        let maxGap = 0;
        const timer = setInterval(() => {
            const now = performance.now();
            maxGap = Math.max(maxGap, now - last - TICK_MS);
            last = now;
        }, TICK_MS);
        const ping = async () => {
            const response = await fetch(`${app.baseURL}/api/v1/health`);
            return { status: response.status, endedAt: performance.now() };
        };
        const taskStart = performance.now();
        let running: Promise<unknown>;
        let healthStart: number;
        let request: ReturnType<typeof ping>;
        if (pool.driver === "workerpool") {
            running = pool.run(task(format), data);
            await waitUntilActive(pool);
            healthStart = performance.now();
            request = ping();
        } else {
            healthStart = performance.now();
            request = ping();
            running = pool.run(task(format), data);
        }
        const health = await request;
        await running;
        const taskMs = performance.now() - taskStart;
        clearInterval(timer);
        return {
            healthStatus: health.status,
            healthMs: health.endedAt - healthStart,
            maxLoopGapMs: maxGap,
            taskMs,
        };
    } finally {
        await app.close();
    }
}

// Coste del renderizado solo en el hilo principal: la muestra más rápida, porque bajo carga una lenta subestima.
async function isolatedMs(format: Format): Promise<number> {
    const pool = new InlineComputePool();
    await pool.run(task(format), data);
    let fastest = Number.POSITIVE_INFINITY;
    for (let sample = 0; sample < 3; sample += 1) {
        const start = performance.now();
        await pool.run(task(format), data);
        fastest = Math.min(fastest, performance.now() - start);
    }
    return fastest;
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

for (const format of FORMATS) {
    void test(`R8/RNF02: con workerpool /health y el Event Loop responden bajo el umbral mientras se genera el ${format} de ${String(ROWS)} filas`, async (t) => {
        await workers.run(task(format), data);
        const result = await measureUntil(
            () => measure(workers, format),
            (measured) => measured.healthMs < HEALTH_THRESHOLD_MS && measured.maxLoopGapMs < HEALTH_THRESHOLD_MS,
        );
        t.diagnostic(
            `${format} workerpool: health ${result.healthMs.toFixed(1)} ms, retraso max ${result.maxLoopGapMs.toFixed(1)} ms, tarea ${result.taskMs.toFixed(1)} ms`,
        );
        assert.equal(result.healthStatus, 200);
        assert.ok(result.healthMs < HEALTH_THRESHOLD_MS, `health tardó ${String(result.healthMs)} ms`);
        assert.ok(
            result.maxLoopGapMs < HEALTH_THRESHOLD_MS,
            `retraso del event loop ${String(result.maxLoopGapMs)} ms`,
        );
    });

    void test(`R8/RNF02: contraste, con inline el ${format} bloquea el hilo principal una fracción mínima de su coste de render`, async (t) => {
        const pool = new InlineComputePool();
        await pool.run(task(format), data);
        const isolated = await isolatedMs(format);
        const result = await measureUntil(
            () => measure(pool, format),
            (measured) =>
                measured.maxLoopGapMs >= MIN_BLOCKED_FRACTION[format] * isolated &&
                measured.healthMs >= MIN_BLOCKED_FRACTION[format] * isolated,
        );
        t.diagnostic(
            `${format} inline: health ${result.healthMs.toFixed(1)} ms, retraso max ${result.maxLoopGapMs.toFixed(1)} ms, render solo ${isolated.toFixed(1)} ms`,
        );
        assert.equal(result.healthStatus, 200);
        assert.ok(isolated > 5, `render solo ${String(isolated)} ms`);
        assert.ok(
            result.maxLoopGapMs >= MIN_BLOCKED_FRACTION[format] * isolated,
            `retraso ${String(result.maxLoopGapMs)} ms < ${String(MIN_BLOCKED_FRACTION[format])} x ${String(isolated)} ms`,
        );
        assert.ok(
            result.healthMs >= MIN_BLOCKED_FRACTION[format] * isolated,
            `health ${String(result.healthMs)} ms < ${String(MIN_BLOCKED_FRACTION[format])} x ${String(isolated)} ms`,
        );
    });
}
