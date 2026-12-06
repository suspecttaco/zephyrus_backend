import { test } from "node:test";
import assert from "node:assert/strict";
import type { DocumentRenderers } from "../src/application/compute/document-renderers.js";
import { createComputeTasks } from "../src/application/compute/index.js";
import { renderCsv } from "../src/application/compute/reports/csv-renderer.js";
import { buildExecutiveDocument } from "../src/application/compute/reports/executive-document.js";
import type { ExecutiveDocument } from "../src/application/compute/reports/executive-document.js";
import { ComputeTaskError } from "../src/domain/errors.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { sampleData } from "./support/export-data.js";

function fakeRenderers(received: ExecutiveDocument[]): DocumentRenderers {
    return {
        xlsx: (document) => {
            received.push(document);
            return Promise.resolve(new Uint8Array([1, 2, 3]));
        },
        pdf: (document) => {
            received.push(document);
            return Promise.resolve(new Uint8Array([9, 8]));
        },
    };
}

void test("R8: cada tarea devuelve los bytes del generador y le entrega el documento construido", async () => {
    const received: ExecutiveDocument[] = [];
    const tasks = createComputeTasks({ threadId: 0, documents: fakeRenderers(received) });
    assert.deepEqual(await tasks["reports.export-xlsx"](sampleData()), { bytes: new Uint8Array([1, 2, 3]) });
    assert.deepEqual(await tasks["reports.export-pdf"](sampleData()), { bytes: new Uint8Array([9, 8]) });
    assert.equal(received.length, 2);
    assert.deepEqual(received[0], buildExecutiveDocument(sampleData()));
    assert.deepEqual(received[1], buildExecutiveDocument(sampleData()));
});

void test("R10: sin generadores las dos tareas rechazan", async () => {
    const tasks = createComputeTasks({ threadId: 0 });
    await assert.rejects(tasks["reports.export-xlsx"](sampleData()), { message: "document renderers unavailable" });
    await assert.rejects(tasks["reports.export-pdf"](sampleData()), { message: "document renderers unavailable" });
});

void test("R10: las tareas que no exportan siguen siendo síncronas", () => {
    const tasks = createComputeTasks({ threadId: 3 });
    const result = tasks["diagnostic.thread-id"]({});
    assert.deepEqual(result, { threadId: 3 });
    assert.equal(result instanceof Promise, false);
    const names = Object.keys(tasks).filter((name) => !["reports.export-xlsx", "reports.export-pdf"].includes(name));
    assert.equal(names.length, 12);
});

void test("R10: InlineComputePool convierte el rechazo asíncrono de una tarea en ComputeTaskError", async () => {
    const pool = new InlineComputePool();
    await assert.rejects(
        pool.run("reports.export-xlsx", { ...sampleData(), group: undefined as unknown as { name: string } }),
        (error: unknown) => error instanceof ComputeTaskError,
    );
    await assert.rejects(pool.run("diagnostic.fail", { message: "boom" }), (error: unknown) => {
        return error instanceof ComputeTaskError;
    });
});

void test("R10: InlineComputePool construye los generadores reales y produce archivos", async () => {
    const pool = new InlineComputePool();
    const xlsx = await pool.run("reports.export-xlsx", sampleData());
    const pdf = await pool.run("reports.export-pdf", sampleData());
    assert.deepEqual([...xlsx.bytes.subarray(0, 2)], [0x50, 0x4b]);
    assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
});

void test("R10: un generador que rechaza hace rechazar la tarea con su error", async () => {
    const failing = createComputeTasks({
        threadId: 0,
        documents: {
            xlsx: () => Promise.reject(new Error("render failed")),
            pdf: () => Promise.reject(new Error("render failed")),
        },
    });
    await assert.rejects(failing["reports.export-pdf"](sampleData()), { message: "render failed" });
});

void test("R7: reports.export-csv es sincrona, no necesita generadores y devuelve los bytes de renderCsv", () => {
    const tasks = createComputeTasks({ threadId: 0 });
    const result = tasks["reports.export-csv"](sampleData());
    assert.equal(result instanceof Promise, false);
    assert.deepEqual(result, { bytes: renderCsv(buildExecutiveDocument(sampleData())) });
    assert.deepEqual([...result.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

void test("R7: InlineComputePool produce el CSV real", async () => {
    const { bytes } = await new InlineComputePool().run("reports.export-csv", sampleData());
    assert.ok(Buffer.from(bytes).toString("utf8").includes("Casa Ñandú"));
});
