import { after, test } from "node:test";
import assert from "node:assert/strict";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import {
    BLOCKED_MIN_MS,
    EXPENSES,
    HEALTH_THRESHOLD_MS,
    measure,
    measureAnalytics,
} from "../support/event-loop-reports.js";
import { measureUntil } from "../support/timing-retry.js";

function withinThreshold(result: { healthMs: number; maxLoopGapMs: number }): boolean {
    return result.healthMs < HEALTH_THRESHOLD_MS && result.maxLoopGapMs < HEALTH_THRESHOLD_MS;
}

void test("R5/RNF02: con workerpool y 100 000 gastos /health responde dentro del umbral mientras corre el reporte", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 1,
        taskTimeoutMs: 60_000,
        shutdownTimeoutMs: 1000,
    });
    after(() => pool.close());
    const result = await measureUntil(() => measure(pool), withinThreshold);
    console.log(`reports workerpool: ${JSON.stringify({ expenses: EXPENSES, ...result })}`);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(result.reportMs >= 500, `el reporte duró ${String(result.reportMs)} ms`);
    assert.ok(result.healthMs < HEALTH_THRESHOLD_MS, `health tardó ${String(result.healthMs)} ms`);
    assert.ok(result.maxLoopGapMs < HEALTH_THRESHOLD_MS, `retraso del event loop ${String(result.maxLoopGapMs)} ms`);
});

void test("R5/RNF02: contraste, con inline el mismo reporte bloquea el hilo principal y /health supera el umbral", async () => {
    const pool = new InlineComputePool();
    after(() => pool.close());
    const result = await measureUntil(
        () => measure(pool),
        (measured) => measured.healthMs >= BLOCKED_MIN_MS && measured.maxLoopGapMs >= BLOCKED_MIN_MS,
    );
    console.log(`reports inline: ${JSON.stringify({ expenses: EXPENSES, ...result })}`);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(result.healthMs >= BLOCKED_MIN_MS, `health tardó ${String(result.healthMs)} ms`);
    assert.ok(result.maxLoopGapMs >= BLOCKED_MIN_MS, `retraso del event loop ${String(result.maxLoopGapMs)} ms`);
});

void test("R8/RNF02: con workerpool y 100 000 gastos /health responde dentro del umbral mientras corre analitica", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 2,
        queueMax: 2,
        taskTimeoutMs: 60_000,
        shutdownTimeoutMs: 1000,
    });
    after(() => pool.close());
    const result = await measureUntil(() => measureAnalytics(pool), withinThreshold);
    console.log(`analytics workerpool: ${JSON.stringify({ expenses: EXPENSES, ...result })}`);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(result.healthMs < HEALTH_THRESHOLD_MS, `health tardó ${String(result.healthMs)} ms`);
    assert.ok(result.maxLoopGapMs < HEALTH_THRESHOLD_MS, `retraso del event loop ${String(result.maxLoopGapMs)} ms`);
});

void test("R8/RNF02: contraste, con inline analitica ocupa el hilo principal al menos la mitad de lo que tarda la tarea sola", async () => {
    const pool = new InlineComputePool();
    after(() => pool.close());
    const result = await measureAnalytics(pool);
    console.log(`analytics inline: ${JSON.stringify({ expenses: EXPENSES, ...result })}`);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    // La tarea de analitica es lineal y no llega al segundo con el tope de filas: el contraste es relativo a su coste real.
    assert.ok(
        result.maxLoopGapMs >= result.isolatedMs * 0.5,
        `retraso ${String(result.maxLoopGapMs)} ms frente a ${String(result.isolatedMs)} ms de la tarea sola`,
    );
    assert.ok(
        result.healthMs >= result.isolatedMs * 0.5,
        `health tardó ${String(result.healthMs)} ms frente a ${String(result.isolatedMs)} ms de la tarea sola`,
    );
});
