import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { ExecutiveReportData } from "../src/application/executive-report-data.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";
import { withEntities } from "./support/entities-support.js";
import { DEFAULT_WINDOW, seedRichHousehold } from "./support/export-oracle.js";
import { bigData, sampleData } from "./support/export-data.js";
import { readPdfText, readXlsx } from "./support/export-readers.js";
import { reportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const inline = new InlineComputePool();
const workers = new WorkerPoolComputePool({
    driver: "workerpool",
    minWorkers: 0,
    maxWorkers: 2,
    queueMax: 20,
    taskTimeoutMs: 60_000,
    shutdownTimeoutMs: 1000,
});
after(async () => {
    await inline.close();
    await workers.close();
});

async function bothPools(data: ExecutiveReportData) {
    const [xlsxInline, xlsxWorker, pdfInline, pdfWorker] = await Promise.all([
        inline.run("reports.export-xlsx", data),
        workers.run("reports.export-xlsx", data),
        inline.run("reports.export-pdf", data),
        workers.run("reports.export-pdf", data),
    ]);
    return { xlsxInline, xlsxWorker, pdfInline, pdfWorker };
}

void test("R8: la misma entrada da el mismo contenido con inline y con workerpool; el PDF es idéntico byte a byte", async () => {
    const { xlsxInline, xlsxWorker, pdfInline, pdfWorker } = await bothPools(sampleData());
    assert.ok(xlsxWorker.bytes instanceof Uint8Array);
    assert.ok(pdfWorker.bytes instanceof Uint8Array);
    assert.deepEqual(readXlsx(xlsxInline.bytes).sheets, readXlsx(xlsxWorker.bytes).sheets);
    assert.deepEqual(readPdfText(pdfInline.bytes).pages, readPdfText(pdfWorker.bytes).pages);
    assert.deepEqual(pdfInline.bytes, pdfWorker.bytes);
    assert.deepEqual([...xlsxWorker.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
});

void test("R8: el caso de 5 000 filas también coincide y cabe en el tope de bytes", async () => {
    const data = bigData(5000);
    const { xlsxInline, xlsxWorker, pdfInline, pdfWorker } = await bothPools(data);
    assert.deepEqual(readXlsx(xlsxInline.bytes).sheets, readXlsx(xlsxWorker.bytes).sheets);
    assert.deepEqual(pdfInline.bytes, pdfWorker.bytes);
    assert.ok(readPdfText(pdfWorker.bytes).pageCount > 50);
    for (const bytes of [xlsxWorker.bytes, pdfWorker.bytes]) assert.ok(bytes.length < 5 * 1024 * 1024);
});

void test("R8: el hilo de trabajo carga las librerías diferidas: dos tareas seguidas funcionan en el mismo hilo", async () => {
    const first = await workers.run("reports.export-pdf", sampleData());
    const second = await workers.run("reports.export-pdf", sampleData());
    assert.deepEqual(first.bytes, second.bytes);
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 5,
        taskTimeoutMs: 60_000,
        shutdownTimeoutMs: 1000,
    });
    try {
        const xlsx = await pool.run("reports.export-xlsx", sampleData());
        const pdf = await pool.run("reports.export-pdf", sampleData());
        assert.deepEqual([...xlsx.bytes.subarray(0, 2)], [0x50, 0x4b]);
        assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
        assert.deepEqual(pdf.bytes, first.bytes);
    } finally {
        await pool.close();
    }
});

void test("R8: la respuesta HTTP con workerpool equivale a la de inline (contenido y cabeceras)", async () => {
    const run = async (pool: InlineComputePool | WorkerPoolComputePool) => {
        let result: { excel: Uint8Array; pdf: Uint8Array; headers: [string | null, string | null] } | undefined;
        await withEntities(
            async (app) => {
                const w = await reportsHttpWorld(app);
                await seedRichHousehold(w);
                const excel = await w.download("excel", w.ana, DEFAULT_WINDOW);
                const pdf = await w.download("pdf", w.ana, DEFAULT_WINDOW);
                assert.equal(excel.status, 200);
                assert.equal(pdf.status, 200);
                result = {
                    excel: excel.bytes,
                    pdf: pdf.bytes,
                    headers: [excel.headers.get("content-disposition"), pdf.headers.get("content-length")],
                };
                assert.equal(pdf.headers.get("content-length"), String(pdf.bytes.length));
            },
            { computePool: pool, now: () => NOW },
        );
        if (!result) throw new Error("no result");
        return result;
    };
    const viaInline = await run(inline);
    const viaWorkers = await run(workers);
    // Los ids de usuario son distintos en cada app: se comparan por orden de aparición.
    const normalized = (bytes: Uint8Array): unknown => {
        const seen = new Map<string, string>();
        return readXlsx(bytes).sheets.map((sheet) =>
            sheet.rows.map((row) =>
                row.map((cell) =>
                    typeof cell?.value === "string" && /^[0-9a-f-]{36}$/.test(cell.value)
                        ? (seen.get(cell.value) ?? seen.set(cell.value, `U${String(seen.size + 1)}`).get(cell.value))
                        : cell?.value,
                ),
            ),
        );
    };
    assert.deepEqual(normalized(viaWorkers.excel), normalized(viaInline.excel));
    assert.deepEqual(viaWorkers.pdf, viaInline.pdf);
    assert.equal(viaWorkers.headers[0], viaInline.headers[0]);
    assert.equal(viaWorkers.headers[1], viaInline.headers[1]);
});

void test("R7: el CSV es identico byte a byte con inline y con workerpool, tambien con 5 000 filas y por HTTP", async () => {
    for (const data of [sampleData(), bigData(5000)]) {
        const [viaInline, viaWorkers] = await Promise.all([
            inline.run("reports.export-csv", data),
            workers.run("reports.export-csv", data),
        ]);
        assert.ok(viaWorkers.bytes instanceof Uint8Array);
        assert.deepEqual(viaWorkers.bytes, viaInline.bytes);
        assert.ok(viaWorkers.bytes.length < 5 * 1024 * 1024);
    }
    const run = async (pool: InlineComputePool | WorkerPoolComputePool) => {
        let bytes: Uint8Array | undefined;
        await withEntities(
            async (app) => {
                const w = await reportsHttpWorld(app);
                await seedRichHousehold(w);
                const reply = await w.download("csv", w.ana, DEFAULT_WINDOW);
                assert.equal(reply.status, 200);
                assert.equal(reply.headers.get("content-length"), String(reply.bytes.length));
                bytes = reply.bytes;
            },
            { computePool: pool, now: () => NOW },
        );
        if (!bytes) throw new Error("no result");
        return Buffer.from(bytes)
            .toString("utf8")
            .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID");
    };
    assert.equal(await run(workers), await run(inline));
});
