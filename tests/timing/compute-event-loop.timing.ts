import { after, test } from "node:test";
import assert from "node:assert/strict";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import { calibrateIterations, measureHealthDuringBurn } from "../support/rnf02-measure.js";
import { measureUntil } from "../support/timing-retry.js";

// Con workerpool el health responde en pocos ms; 250 ms deja margen para CI lento sin acercarse a la tarea (>= 1 s).
const HEALTH_THRESHOLD_MS = 250;
// Con inline el hilo principal queda bloqueado casi todo el tiempo de la tarea: debe superar con holgura el umbral.
const BLOCKED_MIN_MS = 500;
const MIN_TASK_MS = 1000;

void test("R11/RNF02: con workerpool /health responde dentro del umbral mientras la tarea sigue en curso", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 1,
        taskTimeoutMs: 60_000,
        shutdownTimeoutMs: 1000,
    });
    after(() => pool.close());
    // Se calibra justo antes de medir: al importar el módulo la suite completa aún compite por CPU y subestimaría la velocidad.
    const result = await measureUntil(
        () => measureHealthDuringBurn(pool, calibrateIterations()),
        (measured) =>
            measured.taskMs >= MIN_TASK_MS &&
            measured.healthMs < HEALTH_THRESHOLD_MS &&
            measured.maxLoopGapMs < HEALTH_THRESHOLD_MS,
    );
    assert.equal(result.healthStatus, 200);
    assert.ok(result.taskMs >= MIN_TASK_MS, `la tarea duró ${String(result.taskMs)} ms`);
    assert.ok(result.healthMs < HEALTH_THRESHOLD_MS, `health tardó ${String(result.healthMs)} ms`);
    assert.ok(result.maxLoopGapMs < HEALTH_THRESHOLD_MS, `retraso del event loop ${String(result.maxLoopGapMs)} ms`);
    assert.ok(result.healthMs < result.taskMs / 4);
});

void test("R11/RNF02: contraste, con inline la misma tarea bloquea el hilo principal y /health tarda más que el umbral", async () => {
    const pool = new InlineComputePool();
    after(() => pool.close());
    // Se calibra justo antes de medir: al importar el módulo la suite completa aún compite por CPU y subestimaría la velocidad.
    const result = await measureUntil(
        () => measureHealthDuringBurn(pool, calibrateIterations()),
        (measured) =>
            measured.taskMs >= MIN_TASK_MS &&
            measured.healthMs >= BLOCKED_MIN_MS &&
            measured.maxLoopGapMs >= BLOCKED_MIN_MS,
    );
    assert.equal(result.healthStatus, 200);
    assert.ok(result.taskMs >= MIN_TASK_MS, `la tarea duró ${String(result.taskMs)} ms`);
    assert.ok(result.healthMs >= BLOCKED_MIN_MS, `health tardó ${String(result.healthMs)} ms`);
    assert.ok(result.healthMs > HEALTH_THRESHOLD_MS);
    assert.ok(result.maxLoopGapMs >= BLOCKED_MIN_MS, `retraso del event loop ${String(result.maxLoopGapMs)} ms`);
});
