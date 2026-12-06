import { test } from "node:test";
import assert from "node:assert/strict";
import type { ComputePool } from "../src/application/compute-pool.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";
import { loadComputeConfig } from "../src/infrastructure/compute/compute-config.js";

void test("R1: el catálogo tipa tarea y payload y ambos adaptadores satisfacen el puerto", async () => {
    const pool: ComputePool = new InlineComputePool();
    const result: { checksum: number } = await pool.run("diagnostic.cpu-burn", { iterations: 10 });
    assert.equal(typeof result.checksum, "number");

    // @ts-expect-error la tarea no pertenece al catálogo
    void pool.run("diagnostic.unknown", {}).catch(() => undefined);
    // @ts-expect-error el payload no coincide con la tarea
    void pool.run("diagnostic.cpu-burn", { iterations: "10" }).catch(() => undefined);
    // @ts-expect-error el resultado de cpu-burn no tiene value
    const wrong: { value: unknown } = await pool.run("diagnostic.cpu-burn", { iterations: 1 });
    assert.equal(wrong.value, undefined);
    await pool.close();

    const threaded: ComputePool = new WorkerPoolComputePool(loadComputeConfig({}));
    assert.equal(threaded.driver, "workerpool");
    await threaded.close();
});

void test("R8: el catálogo tipa las tareas de exportación con el documento de entrada y bytes de salida", async () => {
    const pool: ComputePool = new InlineComputePool();
    const { sampleData } = await import("./support/export-data.js");
    const result: { bytes: Uint8Array } = await pool.run("reports.export-pdf", sampleData());
    assert.ok(result.bytes.length > 0);
    // @ts-expect-error el payload de exportación es el documento, no un conteo de iteraciones
    void pool.run("reports.export-xlsx", { iterations: 10 }).catch(() => undefined);
    // @ts-expect-error la salida de exportación son bytes, no un checksum
    const wrong: { checksum: number } = await pool.run("reports.export-xlsx", sampleData());
    assert.equal(wrong.checksum, undefined);
    await pool.close();
});
