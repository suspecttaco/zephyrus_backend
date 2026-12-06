import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";
import { loadComputeConfig } from "../src/infrastructure/compute/compute-config.js";
import { calibrateIterations, measureHealthDuringBurn } from "../tests/support/rnf02-measure.js";

const iterations = calibrateIterations();
const threaded = new WorkerPoolComputePool(loadComputeConfig({ COMPUTE_MAX_WORKERS: "1" }));
const inline = new InlineComputePool();

const rows = [
    ["workerpool", await measureHealthDuringBurn(threaded, iterations)],
    ["inline", await measureHealthDuringBurn(inline, iterations)],
] as const;
await Promise.all([threaded.close(), inline.close()]);

console.log(`RNF02: tarea cpu-burn de ${String(iterations)} iteraciones`);
for (const [driver, result] of rows) {
    console.log(
        `${driver.padEnd(10)} health=${String(result.healthStatus)} en ${result.healthMs.toFixed(1)} ms; ` +
            `retraso maximo del event loop ${result.maxLoopGapMs.toFixed(1)} ms; tarea ${result.taskMs.toFixed(0)} ms`,
    );
}
