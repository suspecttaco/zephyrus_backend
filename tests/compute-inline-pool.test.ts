import { test } from "node:test";
import assert from "node:assert/strict";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { defineComputePoolContract } from "./contracts/compute-pool-contract.js";

defineComputePoolContract("inline", "inline", () => new InlineComputePool());

void test("R9: el adaptador inline corre en el hilo principal (threadId 0) y reporta stats vacías", async () => {
    const pool = new InlineComputePool();
    assert.deepEqual(await pool.run("diagnostic.thread-id", {}), { threadId: 0 });
    assert.deepEqual(pool.stats(), {
        driver: "inline",
        totalWorkers: 0,
        busyWorkers: 0,
        idleWorkers: 0,
        pendingTasks: 0,
        activeTasks: 0,
    });
    await pool.close();
});
