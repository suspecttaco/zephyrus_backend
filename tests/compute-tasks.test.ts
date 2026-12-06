import { test } from "node:test";
import assert from "node:assert/strict";
import { createComputeTasks, isComputeTaskName } from "../src/application/compute/index.js";
import type { ComputeTaskCatalog } from "../src/application/compute-pool.js";

const CATALOG_NAMES: (keyof ComputeTaskCatalog)[] = [
    "diagnostic.cpu-burn",
    "diagnostic.echo",
    "diagnostic.thread-id",
    "diagnostic.fail",
    "reports.household-balance",
    "reports.personal-balance",
    "reports.household-distribution",
    "reports.personal-distribution",
    "reports.budget-vs-actual",
    "reports.household-analytics",
    "reports.simplified-debts",
    "reports.export-xlsx",
    "reports.export-pdf",
    "reports.export-csv",
];

void test("R2: el registro y el catálogo tienen las mismas claves", () => {
    const tasks = createComputeTasks({ threadId: 0 });
    assert.deepEqual(Object.keys(tasks).sort(), [...CATALOG_NAMES].sort());
    for (const name of CATALOG_NAMES) assert.ok(isComputeTaskName(name));
    assert.equal(isComputeTaskName("diagnostic.other"), false);
    assert.equal(isComputeTaskName("toString"), false);
});

void test("R2: cpu-burn es determinista y devuelve el checksum esperado", () => {
    const { "diagnostic.cpu-burn": burn } = createComputeTasks({ threadId: 0 });
    assert.deepEqual(burn({ iterations: 0 }), { checksum: 0 });
    assert.deepEqual(burn({ iterations: 1000 }), { checksum: 691_508_967 });
    assert.deepEqual(burn({ iterations: 1000 }), burn({ iterations: 1000 }));
});

void test("R2: echo devuelve el valor, thread-id el del entorno y fail lanza el mensaje", () => {
    const tasks = createComputeTasks({ threadId: 7 });
    assert.deepEqual(tasks["diagnostic.echo"]({ value: { n: [1, 2] } }), { value: { n: [1, 2] } });
    assert.deepEqual(tasks["diagnostic.thread-id"]({}), { threadId: 7 });
    assert.throws(() => tasks["diagnostic.fail"]({ message: "boom" }), { message: "boom" });
});
