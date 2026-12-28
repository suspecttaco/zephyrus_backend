import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AppDependencies } from "../src/presentation/app.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";
import { readPdfText, readXlsx } from "./support/export-readers.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ExportRoute, ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const overrides = { now: () => NOW };
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ROUTES: ExportRoute[] = ["excel", "pdf"];

const withWorld = (
    run: (w: ReportsHttpWorld, app: EntitiesApp) => Promise<void>,
    extra: Partial<AppDependencies> = {},
) => withEntities(async (app) => run(await reportsHttpWorld(app), app), { ...overrides, ...extra });

async function seed(w: ReportsHttpWorld): Promise<void> {
    await w.spend({
        amountInCents: 3000,
        date: new Date("2026-09-10T12:00:00Z"),
        shares: [
            [w.ana, 1000],
            [w.beto, 2000],
        ],
    });
    await w.spend({ amountInCents: 1200, paidBy: w.beto, date: new Date("2026-10-05T12:00:00Z") });
    await w.spend({ amountInCents: 500, date: new Date("2026-11-10T12:00:00Z"), shares: [[w.beto, 500]] });
    await w.budget({ limitAmountInCents: 2000 });
    await w.owes(w.beto, w.ana, 2500);
}

void test("R1/R3: 200 con el archivo, tipo exacto, nombre, longitud, no-store, nosniff y firmas", () =>
    withWorld(async (w) => {
        await seed(w);
        const xlsx = await w.download("excel", w.ana);
        assert.equal(xlsx.status, 200);
        assert.equal(xlsx.headers.get("content-type"), XLSX_TYPE);
        assert.equal(
            xlsx.headers.get("content-disposition"),
            'attachment; filename="reporte-ejecutivo-20260601-20261130.xlsx"',
        );
        assert.equal(xlsx.headers.get("content-length"), String(xlsx.bytes.length));
        assert.equal(xlsx.headers.get("cache-control"), "no-store");
        assert.equal(xlsx.headers.get("pragma"), "no-cache");
        assert.equal(xlsx.headers.get("x-content-type-options"), "nosniff");
        assert.equal(xlsx.headers.get("content-encoding"), null);
        assert.deepEqual([...xlsx.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

        const pdf = await w.download("pdf", w.beto);
        assert.equal(pdf.status, 200);
        assert.equal(pdf.headers.get("content-type"), "application/pdf");
        assert.equal(
            pdf.headers.get("content-disposition"),
            'attachment; filename="reporte-ejecutivo-20260601-20261130.pdf"',
        );
        assert.equal(pdf.headers.get("content-length"), String(pdf.bytes.length));
        assert.equal(pdf.headers.get("cache-control"), "no-store");
        assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
        assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
        assert.match(readPdfText(pdf.bytes).raw.trimEnd(), /%%EOF$/);
    }));

void test("R2: el contenido sale de los datos reales: ventana de 6 meses, gastos, presupuesto y deuda", () =>
    withWorld(async (w) => {
        await seed(w);
        const file = readXlsx((await w.download("excel", w.lector)).bytes);
        const summary = file.sheet("Resumen");
        const fact = (label: string) => summary.rows.find((row) => row[0]?.value === label)?.[1]?.value;
        assert.equal(fact("Periodo"), "01/06/2026 al 30/11/2026");
        assert.equal(fact("Gasto total"), 47);
        assert.equal(fact("Número de gastos"), 3);
        assert.equal(fact("Pagos para saldar"), 1);
        const series = file.sheet("Analítica").rows.filter((row) => /^2026-\d\d$/.test(String(row[0]?.value)));
        assert.deepEqual(
            series.map((row) => row[0]?.value),
            ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
        );
        const pdf = readPdfText((await w.download("pdf", w.ana)).bytes);
        assert.ok(pdf.lines.includes("Periodo: 01/06/2026 al 30/11/2026"));
        assert.ok(pdf.lines.includes("$47.00"));
    }));

void test("R2/R11: mes y rango fijan la ventana y el nombre del archivo", () =>
    withWorld(async (w) => {
        await seed(w);
        const month = await w.download("pdf", w.ana, "mes=2026-10");
        assert.equal(
            month.headers.get("content-disposition"),
            'attachment; filename="reporte-ejecutivo-20261001-20261031.pdf"',
        );
        assert.ok(readPdfText(month.bytes).lines.includes("Periodo: 01/10/2026 al 31/10/2026"));
        const bare = await w.download("excel", w.ana, "mes=9");
        assert.equal(
            bare.headers.get("content-disposition"),
            'attachment; filename="reporte-ejecutivo-20260901-20260930.xlsx"',
        );
        const range = await w.download("excel", w.ana, "from=2026-09-15T00:00:00Z&to=2026-11-15T00:00:00Z");
        assert.equal(range.status, 200);
        assert.equal(
            range.headers.get("content-disposition"),
            'attachment; filename="reporte-ejecutivo-20260914-20261114.xlsx"',
        );
    }));

void test("R2: 400 invalid_request con details para cada validación, en ambas rutas", () =>
    withWorld(async (w, app) => {
        const bad = [
            "mes=2026-11&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z",
            "from=2026-01-01T00:00:00Z",
            "to=2026-01-01T00:00:00Z",
            "from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z",
            "from=2026-01-01T00:00:00Z&to=2027-01-03T00:00:00Z",
            "mes=13",
            "extra=1",
        ];
        for (const route of ROUTES) {
            for (const query of bad) {
                const reply = await w.download(route, w.ana, query);
                assert.equal(reply.status, 400, `${route} ${query}`);
                assert.equal(errorCode(reply), "invalid_request");
                assert.ok(Array.isArray((reply.body.error as Body).details), query);
                assert.equal(reply.headers.get("content-disposition"), null);
            }
            assert.equal((await app.call("GET", `/api/v1/reportes/exportar/${route}`, w.ana)).status, 400);
            assert.equal((await app.call("GET", `/api/v1/reportes/exportar/${route}?grupo=nope`, w.ana)).status, 400);
        }
    }));

void test("R3: sin token 401 antes de validar; 403 al ajeno exista o no el hogar; tambien al administrador sin hogar", () =>
    withWorld(async (w, app) => {
        for (const route of ROUTES) {
            for (const path of [
                w.exportPath(route, ""),
                `/api/v1/reportes/exportar/${route}`,
                `/api/v1/reportes/exportar/${route}?grupo=nope&x=1`,
            ]) {
                const reply = await app.call("GET", path);
                assert.equal(reply.status, 401, path);
                assert.equal(errorCode(reply), "unauthorized");
            }
            assert.equal((await w.download(route, w.ajeno)).status, 403);
            assert.equal((await w.download(route, w.ajeno, "", randomUUID())).status, 403);
            assert.equal((await w.download(route, w.adminGlobal, "", randomUUID())).status, 403);
            for (const who of [w.ana, w.beto, w.lector]) {
                assert.equal((await w.download(route, who)).status, 200);
            }
            assert.equal((await w.download(route, w.adminGlobal)).status, 403);
        }
    }));

void test("R3: otros métodos y HEAD dan 405 con Allow: GET sin generar archivo", () =>
    withWorld(async (w, app) => {
        for (const route of ROUTES) {
            for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const reply = await app.call(
                    method,
                    w.exportPath(route, ""),
                    w.ana,
                    method === "DELETE" ? undefined : {},
                );
                assert.equal(reply.status, 405, `${route} ${method}`);
                assert.equal(reply.headers.get("allow"), "GET");
                assert.equal(errorCode(reply), "method_not_allowed");
            }
            const head = await app.send("HEAD", w.exportPath(route, ""), { token: w.ana.token });
            assert.equal(head.status, 405);
            assert.equal(head.headers.get("allow"), "GET");
            assert.equal(head.headers.get("content-disposition"), null);
            assert.equal(await head.text(), "");
        }
    }));

void test("R9: 422 por exceso de filas y por bytes con topes inyectados; el error es JSON, nunca un archivo parcial", async () => {
    for (const route of ROUTES) {
        await withWorld(
            async (w) => {
                await seed(w);
                const reply = await w.download(route, w.ana);
                assert.equal(reply.status, 422);
                assert.equal(errorCode(reply), "unprocessable_entity");
                assert.match(reply.headers.get("content-type") ?? "", /json/);
                assert.equal(reply.headers.get("content-disposition"), null);
            },
            { reportExportMaxRows: 3 },
        );
        await withWorld(
            async (w) => {
                await seed(w);
                const reply = await w.download(route, w.ana);
                assert.equal(reply.status, 422);
                assert.equal(errorCode(reply), "unprocessable_entity");
                assert.equal(reply.headers.get("content-disposition"), null);
                assert.ok(reply.bytes.length < 500);
            },
            { reportExportMaxBytes: 100 },
        );
    }
});

void test("R9: el tope de hechos de los reportes también responde 422 en la exportación", () =>
    withWorld(
        async (w) => {
            await w.spend({ amountInCents: 100 });
            assert.equal((await w.download("pdf", w.ana)).status, 200);
            await w.spend({ amountInCents: 200 });
            assert.equal((await w.download("pdf", w.ana)).status, 422);
        },
        { reportMaxFacts: 1 },
    ));

void test("R1: un hogar vacío responde 200 con archivo válido, nunca 404", () =>
    withWorld(async (w) => {
        const reply = await w.download("pdf", w.ana);
        assert.equal(reply.status, 200);
        assert.ok(readPdfText(reply.bytes).lines.includes("Sin datos en el periodo"));
    }));
