import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AppDependencies } from "../src/presentation/app.js";
import { csvFacts, readCsv } from "./support/csv-reader.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ExportRoute, ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const overrides = { now: () => NOW };
const ROUTES: ExportRoute[] = ["export-csv", "csv"];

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

void test("R2: 200 con el CSV, cabeceras exactas, BOM y mismo cuerpo en ambas rutas", () =>
    withWorld(async (w) => {
        await seed(w);
        const bodies: string[] = [];
        for (const route of ROUTES) {
            const reply = await w.download(route, w.ana);
            assert.equal(reply.status, 200, route);
            assert.equal(reply.headers.get("content-type"), "text/csv; charset=utf-8");
            assert.equal(
                reply.headers.get("content-disposition"),
                'attachment; filename="reporte-ejecutivo-20260601-20261130.csv"',
            );
            assert.equal(reply.headers.get("content-length"), String(reply.bytes.length));
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.equal(reply.headers.get("pragma"), "no-cache");
            assert.equal(reply.headers.get("x-content-type-options"), "nosniff");
            assert.equal(reply.headers.get("content-encoding"), null);
            assert.deepEqual([...reply.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
            const text = Buffer.from(reply.bytes).toString("utf8");
            assert.ok(text.includes("\r\n"));
            bodies.push(text.replace(/^Generado,.*$/m, ""));
        }
        assert.equal(bodies[0], bodies[1]);
    }));

void test("R2/R5: el contenido sale de los datos reales y la ventana por defecto es de 6 meses", () =>
    withWorld(async (w) => {
        await seed(w);
        for (const route of ROUTES) {
            const rows = readCsv((await w.download(route, w.lector)).bytes);
            const facts = csvFacts(rows);
            assert.equal(facts.get("Periodo"), "01/06/2026 al 30/11/2026");
            assert.equal(facts.get("Gasto total"), "47.00");
            assert.equal(facts.get("Número de gastos"), "3");
            assert.equal(facts.get("Pagos para saldar"), "1");
            const months = rows.map((row) => row[0]).filter((cell) => /^2026-\d\d$/.test(cell));
            assert.ok(
                ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].every((m) => months.includes(m)),
            );
        }
    }));

void test("R3: mes y rango fijan la ventana y el nombre del archivo", () =>
    withWorld(async (w) => {
        await seed(w);
        for (const route of ROUTES) {
            const month = await w.download(route, w.ana, "mes=2026-10");
            assert.equal(
                month.headers.get("content-disposition"),
                'attachment; filename="reporte-ejecutivo-20261001-20261031.csv"',
            );
            assert.equal(csvFacts(readCsv(month.bytes)).get("Periodo"), "01/10/2026 al 31/10/2026");
            const range = await w.download(route, w.ana, "from=2026-09-15T00:00:00Z&to=2026-11-15T00:00:00Z");
            assert.equal(range.status, 200);
            assert.equal(
                range.headers.get("content-disposition"),
                'attachment; filename="reporte-ejecutivo-20260914-20261114.csv"',
            );
        }
    }));

void test("R3: 400 invalid_request con details para cada validacion, en ambas rutas", () =>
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
            const base = w.exportPath(route, "").split("?")[0];
            assert.equal((await app.call("GET", base, w.ana)).status, 400);
            assert.equal((await app.call("GET", `${base}?grupo=nope`, w.ana)).status, 400);
        }
    }));

void test("R4: sin token 401 antes de validar; 403 al ajeno; 404 al admin sin hogar; lector y admin global 200", () =>
    withWorld(async (w, app) => {
        for (const route of ROUTES) {
            const base = w.exportPath(route, "").split("?")[0];
            for (const path of [w.exportPath(route, ""), base, `${base}?grupo=nope&x=1`]) {
                const reply = await app.call("GET", path);
                assert.equal(reply.status, 401, path);
                assert.equal(errorCode(reply), "unauthorized");
            }
            assert.equal((await w.download(route, w.ajeno)).status, 403);
            assert.equal((await w.download(route, w.ajeno, "", randomUUID())).status, 403);
            assert.equal((await w.download(route, w.adminGlobal, "", randomUUID())).status, 404);
            for (const who of [w.ana, w.beto, w.lector, w.adminGlobal]) {
                assert.equal((await w.download(route, who)).status, 200);
            }
        }
    }));

void test("R4: otros metodos y HEAD dan 405 con Allow: GET en ambas rutas", () =>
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

void test("R8: 422 por filas y por bytes con topes inyectados; el error es JSON, nunca un CSV parcial", async () => {
    for (const route of ROUTES) {
        for (const extra of [{ reportExportMaxRows: 3 }, { reportExportMaxBytes: 100 }]) {
            await withWorld(async (w) => {
                await seed(w);
                const reply = await w.download(route, w.ana);
                assert.equal(reply.status, 422);
                assert.equal(errorCode(reply), "unprocessable_entity");
                assert.match(reply.headers.get("content-type") ?? "", /json/);
                assert.equal(reply.headers.get("content-disposition"), null);
                assert.ok(reply.bytes.length < 500);
            }, extra);
        }
    }
});

void test("R2: un hogar vacio responde 200 con la nota, nunca 404", () =>
    withWorld(async (w) => {
        for (const route of ROUTES) {
            const reply = await w.download(route, w.ana);
            assert.equal(reply.status, 200);
            assert.ok(readCsv(reply.bytes).some((row) => row[0] === "Sin datos en el periodo"));
        }
    }));
