import type { ComputePool } from "../../application/compute-pool.js";
import type { ComputeConfig } from "./compute-config.js";
import { InlineComputePool } from "./inline-compute-pool.js";
import { WorkerPoolComputePool } from "./worker-pool-compute-pool.js";

export function createComputePool(config: ComputeConfig): ComputePool {
    return config.driver === "inline" ? new InlineComputePool() : new WorkerPoolComputePool(config);
}
