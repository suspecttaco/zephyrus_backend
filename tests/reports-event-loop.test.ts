import { after, test } from "node:test";
import assert from "node:assert/strict";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";
import { EXPENSES, measure, measureAnalytics } from "./support/event-loop-reports.js";
import { measureUntil } from "./support/timing-retry.js";
import type { Measurement } from "./support/event-loop-reports.js";

// Las aserciones son relativas a la duración del propio reporte: no dependen de la velocidad de la máquina ni de la carga.
// Los umbrales absolutos de RNF02 (250 ms) viven en tests/timing/reports-event-loop.timing.ts.
const BLOCKED_FRACTION = 0.5;

const workerPool = () =>
    new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 2,
        queueMax: 2,
        taskTimeoutMs: 60_000,
        shutdownTimeoutMs: 1000,
    });

function freeLoop(result: Pick<Measurement, "healthMs" | "maxLoopGapMs" | "reportMs">): boolean {
    return (
        result.healthMs < result.reportMs * BLOCKED_FRACTION && result.maxLoopGapMs < result.reportMs * BLOCKED_FRACTION
    );
}

void test("R8/RNF02 relativo: con workerpool /health termina antes que el reporte de presupuesto y el loop no se bloquea la mitad de su duracion", async () => {
    const pool = workerPool();
    after(() => pool.close());
    const result = await measureUntil(() => measure(pool), freeLoop);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(
        result.healthMs < result.reportMs * BLOCKED_FRACTION,
        `health ${String(result.healthMs)} ms frente a un reporte de ${String(result.reportMs)} ms`,
    );
    assert.ok(
        result.maxLoopGapMs < result.reportMs * BLOCKED_FRACTION,
        `retraso ${String(result.maxLoopGapMs)} ms frente a un reporte de ${String(result.reportMs)} ms`,
    );
});

void test("R8/RNF02 relativo: con inline el mismo reporte de presupuesto bloquea el hilo al menos la mitad de su duracion y /health espera", async () => {
    const pool = new InlineComputePool();
    after(() => pool.close());
    const result = await measure(pool);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(
        result.maxLoopGapMs >= result.reportMs * BLOCKED_FRACTION,
        `retraso ${String(result.maxLoopGapMs)} ms frente a un reporte de ${String(result.reportMs)} ms`,
    );
    assert.ok(
        result.healthMs >= result.reportMs * BLOCKED_FRACTION,
        `health ${String(result.healthMs)} ms frente a un reporte de ${String(result.reportMs)} ms`,
    );
});

void test("R8/RNF02 relativo: con workerpool /health de la analitica termina antes que el propio reporte", async () => {
    const pool = workerPool();
    after(() => pool.close());
    const result = await measureAnalytics(pool);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(
        result.healthMs < result.reportMs,
        `health ${String(result.healthMs)} ms frente a un reporte de ${String(result.reportMs)} ms (${String(EXPENSES)} gastos)`,
    );
});

void test("R8/RNF02 relativo: con inline la analitica ocupa el hilo principal al menos la mitad de lo que tarda la tarea sola", async () => {
    const pool = new InlineComputePool();
    after(() => pool.close());
    const result = await measureAnalytics(pool);
    assert.equal(result.reportStatus, 200);
    assert.equal(result.healthStatus, 200);
    assert.ok(
        result.maxLoopGapMs >= result.isolatedMs * BLOCKED_FRACTION,
        `retraso ${String(result.maxLoopGapMs)} ms frente a ${String(result.isolatedMs)} ms de la tarea sola`,
    );
    assert.ok(
        result.healthMs >= result.isolatedMs * BLOCKED_FRACTION,
        `health tardó ${String(result.healthMs)} ms frente a ${String(result.isolatedMs)} ms de la tarea sola`,
    );
});
