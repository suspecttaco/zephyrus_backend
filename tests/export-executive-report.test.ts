import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReportPeriod } from "../src/application/report-period.js";
import { exportFileName } from "../src/application/use-cases/reports/export-executive-report.js";
import {
    ComputeTimeoutError,
    ComputeUnavailableError,
    ForbiddenError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { counting } from "./support/counting-repositories.js";
import { countedReports, exporterFor, recordingPool, seedExportData } from "./support/export-world.js";
import { readPdfText, readXlsx } from "./support/export-readers.js";
import { REPORT_RANGE } from "./support/report-facts.js";
import { NOW, reportsWorld } from "./support/reports-world.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const period = REPORT_RANGE;

void test("R3/R4: cada rol del hogar recibe el archivo en ambos formatos", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    const exporter = exporterFor(w, new InlineComputePool());
    for (const context of [w.people.groupAdmin, w.people.member, w.people.reader]) {
        const xlsx = await exporter.execute({ context, groupId: DEMO_GROUP_ID, period, format: "xlsx" });
        assert.equal(xlsx.format, "xlsx");
        assert.deepEqual([...xlsx.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
        const pdf = await exporter.execute({ context, groupId: DEMO_GROUP_ID, period, format: "pdf" });
        assert.equal(pdf.format, "pdf");
        assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
        assert.equal(xlsx.fileName, "reporte-ejecutivo-20261101-20261130.xlsx");
        assert.equal(pdf.fileName, "reporte-ejecutivo-20261101-20261130.pdf");
    }
});

void test("R3: un no miembro recibe Forbidden exista o no el hogar, sin leer datos ni encolar la generación", async () => {
    const w = await reportsWorld();
    const users = counting(w.repos.userRepository);
    const pool = recordingPool(new InlineComputePool());
    const counted = countedReports(w, pool);
    const exporter = exporterFor(w, pool, { ...counted, users: users.repo });
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => exporter.execute({ context: w.people.outsider, groupId, period, format: "pdf" }),
            ForbiddenError,
        );
    }
    assert.deepEqual(counted.reportData.calls, {});
    assert.deepEqual(users.calls, {});
    assert.deepEqual(pool.runs, []);
});

void test("R3: el administrador del sistema ajeno recibe Forbidden, exista o no el hogar", async () => {
    const w = await reportsWorld();
    const pool = recordingPool(new InlineComputePool());
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () =>
                exporterFor(w, pool).execute({
                    context: w.people.globalAdmin,
                    groupId,
                    period,
                    format: "xlsx",
                }),
            ForbiddenError,
        );
    }
    assert.deepEqual(pool.exports, []);
});

void test("R1: un hogar sin datos produce un archivo válido con la nota Sin datos en el periodo", async () => {
    const w = await reportsWorld();
    const exporter = exporterFor(w, new InlineComputePool());
    const pdf = await exporter.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "pdf" });
    assert.ok(readPdfText(pdf.bytes).lines.includes("Sin datos en el periodo"));
    const xlsx = await exporter.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "xlsx" });
    const summary = readXlsx(xlsx.bytes).sheet("Resumen");
    assert.ok(summary.rows.some((row) => row[0]?.value === "Sin datos en el periodo"));
});

void test("R9: más filas que maxRows responde UnprocessableEntity sin ejecutar la tarea; justo el tope es válido", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    const probe = recordingPool(new InlineComputePool());
    await exporterFor(w, probe).execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "pdf" });
    const data = probe.exports[0].payload;
    const rows =
        data.balance.members.length +
        data.distribution.byCategory.length +
        data.distribution.byPerson.length +
        data.budget.rows.length +
        data.budget.unbudgeted.length +
        data.analytics.series.length +
        data.analytics.members.length +
        data.analytics.debts.nodes.length +
        data.analytics.debts.edges.length;
    assert.ok(rows > 5);
    const pool = recordingPool(new InlineComputePool());
    await exporterFor(w, pool, { maxRows: rows }).execute({
        context: w.people.member,
        groupId: DEMO_GROUP_ID,
        period,
        format: "xlsx",
    });
    assert.equal(pool.exports.length, 1);
    const rejected = recordingPool(new InlineComputePool());
    await assert.rejects(
        () =>
            exporterFor(w, rejected, { maxRows: rows - 1 }).execute({
                context: w.people.member,
                groupId: DEMO_GROUP_ID,
                period,
                format: "xlsx",
            }),
        UnprocessableEntityError,
    );
    assert.deepEqual(rejected.exports, []);
});

void test("R9: un archivo mayor que maxBytes responde UnprocessableEntity; justo el tope es válido", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    const base = { context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "pdf" } as const;
    const { bytes } = await exporterFor(w, new InlineComputePool()).execute(base);
    const exact = await exporterFor(w, new InlineComputePool(), { maxBytes: bytes.length }).execute(base);
    assert.equal(exact.bytes.length, bytes.length);
    await assert.rejects(
        () => exporterFor(w, new InlineComputePool(), { maxBytes: bytes.length - 1 }).execute(base),
        UnprocessableEntityError,
    );
});

void test("R9: un ComputeError del pool sube sin envolver", async () => {
    for (const error of [new ComputeTimeoutError(), new ComputeUnavailableError("saturated")]) {
        const w = await reportsWorld();
        const exporter = exporterFor(w, recordingPool(new InlineComputePool(), error));
        await assert.rejects(
            () => exporter.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "pdf" }),
            (thrown: unknown) => thrown === error,
        );
    }
});

void test("R4: el payload de la tarea no lleva cuentas, saldos personales ni correos", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    const pool = recordingPool(new InlineComputePool());
    await exporterFor(w, pool).execute({
        context: w.people.groupAdmin,
        groupId: DEMO_GROUP_ID,
        period,
        format: "xlsx",
    });
    const [{ task, payload }] = pool.exports;
    assert.equal(task, "reports.export-xlsx");
    assert.deepEqual(Object.keys(payload).sort(), [
        "analytics",
        "balance",
        "budget",
        "distribution",
        "generatedAtMs",
        "group",
        "memberNames",
        "period",
        "timeZone",
    ]);
    const text = JSON.stringify(payload);
    assert.doesNotMatch(text, /Cuenta Privada Secreta|987654|@example\.test|passwordHash|email/i);
    assert.deepEqual(payload.group, { name: "Casa demo" });
});

void test("R4: la exportación no lee cuentas ni movimientos aunque el solicitante tenga muchos", async () => {
    const w = await reportsWorld({ maxFacts: 5 });
    await seedExportData(w);
    const pool = recordingPool(new InlineComputePool());
    const counted = countedReports(w, pool);
    const exporter = exporterFor(w, pool, counted);
    await exporter.execute({ context: w.people.groupAdmin, groupId: DEMO_GROUP_ID, period, format: "pdf" });
    assert.deepEqual(counted.accounts.calls, {});
    assert.equal(counted.reportData.calls.movementFacts, undefined);
    assert.ok(counted.reportData.calls.expenseFacts > 0);
    assert.ok(!pool.runs.includes("reports.personal-balance"));
    assert.ok(!pool.runs.includes("reports.personal-distribution"));
});

void test("R7: nombres de miembros sin correo y ex miembros sin registro con nombre null; generatedAtMs sale de now", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    const pool = recordingPool(new InlineComputePool());
    await exporterFor(w, pool, { now: () => new Date(NOW.getTime() + 5000) }).execute({
        context: w.people.member,
        groupId: DEMO_GROUP_ID,
        period,
        format: "pdf",
    });
    const { payload } = pool.exports[0];
    assert.equal(payload.generatedAtMs, NOW.getTime() + 5000);
    const names = new Map(payload.memberNames.map((entry) => [entry.userId, entry.name]));
    assert.equal(names.get(DEMO_USER_ID), "Demo");
    assert.equal(names.get(OTHER_USER_ID), "Other");
    assert.equal(names.get(w.readerId), null);
    assert.equal(new Set(payload.memberNames.map((entry) => entry.userId)).size, payload.memberNames.length);
    const pdf = readPdfText(
        (
            await exporterFor(w, new InlineComputePool()).execute({
                context: w.people.member,
                groupId: DEMO_GROUP_ID,
                period,
                format: "pdf",
            })
        ).bytes,
    );
    assert.ok(pdf.lines.includes(`Ex miembro (${w.readerId.slice(0, 8)})`));
    assert.ok(pdf.lines.includes("Demo"));
});

void test("R11: nombre de archivo con fechas locales, rango que cruza año y to exacto en medianoche local", () => {
    const june: ReportPeriod = {
        from: new Date("2026-06-01T06:00:00Z"),
        to: new Date("2026-12-01T06:00:00Z"),
    };
    assert.equal(exportFileName(june, "pdf", DEFAULT_TIME_ZONE), "reporte-ejecutivo-20260601-20261130.pdf");
    assert.equal(exportFileName(june, "xlsx", DEFAULT_TIME_ZONE), "reporte-ejecutivo-20260601-20261130.xlsx");
    const crossing: ReportPeriod = {
        from: new Date("2026-11-01T06:00:00Z"),
        to: new Date("2027-02-01T06:00:00Z"),
    };
    assert.equal(exportFileName(crossing, "pdf", DEFAULT_TIME_ZONE), "reporte-ejecutivo-20261101-20270131.pdf");
    const exact: ReportPeriod = { from: new Date("2026-11-15T06:00:00Z"), to: new Date("2026-11-20T06:00:00Z") };
    assert.equal(exportFileName(exact, "xlsx", DEFAULT_TIME_ZONE), "reporte-ejecutivo-20261115-20261119.xlsx");
    const lateUtc: ReportPeriod = { from: new Date("2026-12-01T05:30:00Z"), to: new Date("2026-12-05T03:00:00Z") };
    assert.equal(exportFileName(lateUtc, "pdf", DEFAULT_TIME_ZONE), "reporte-ejecutivo-20261130-20261204.pdf");
    for (const name of [
        exportFileName(june, "pdf", DEFAULT_TIME_ZONE),
        exportFileName(crossing, "xlsx", DEFAULT_TIME_ZONE),
        exportFileName(lateUtc, "pdf", DEFAULT_TIME_ZONE),
    ]) {
        assert.match(name, /^[a-z0-9.-]+$/);
    }
});

void test("R7: quien deja el hogar y conserva su registro de usuario sale enmascarado en payload, xlsx y PDF sin leer su usuario", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    await w.repos.groupMembershipRepository.remove(DEMO_GROUP_ID, OTHER_USER_ID);
    assert.ok(await w.repos.userRepository.findById(OTHER_USER_ID));
    const users = counting(w.repos.userRepository);
    const pool = recordingPool(new InlineComputePool());
    const looked: unknown[] = [];
    users.intercept((_method, args) => {
        looked.push(args[0]);
    });
    const exporter = exporterFor(w, pool, { users: users.repo });
    const input = { context: w.people.groupAdmin, groupId: DEMO_GROUP_ID, period };
    const pdf = await exporter.execute({ ...input, format: "pdf" });
    const xlsx = await exporter.execute({ ...input, format: "xlsx" });
    const masked = `Ex miembro (${OTHER_USER_ID.slice(0, 8)})`;
    const names = new Map(pool.exports[0].payload.memberNames.map((entry) => [entry.userId, entry.name]));
    assert.equal(names.get(OTHER_USER_ID), null);
    assert.equal(names.get(DEMO_USER_ID), "Demo");
    assert.ok(!looked.includes(OTHER_USER_ID));
    assert.ok(looked.includes(DEMO_USER_ID));
    const lines = readPdfText(pdf.bytes).lines;
    assert.ok(lines.includes(masked));
    assert.ok(!lines.includes("Other"));
    const cells = readXlsx(xlsx.bytes)
        .sheet("Distribución")
        .rows.flatMap((row) => row.map((cell) => cell?.value));
    assert.ok(cells.includes(masked));
    assert.ok(!cells.includes("Other"));
});

void test("R2/R4: el CSV llega a cada rol del hogar con el nombre esperado", async () => {
    const w = await reportsWorld();
    await seedExportData(w);
    const exporter = exporterFor(w, new InlineComputePool());
    for (const context of [w.people.groupAdmin, w.people.member, w.people.reader]) {
        const csv = await exporter.execute({ context, groupId: DEMO_GROUP_ID, period, format: "csv" });
        assert.equal(csv.format, "csv");
        assert.deepEqual([...csv.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
        assert.equal(csv.fileName, "reporte-ejecutivo-20261101-20261130.csv");
    }
    const june: ReportPeriod = { from: new Date("2026-06-01T06:00:00Z"), to: new Date("2026-12-01T06:00:00Z") };
    assert.equal(exportFileName(june, "csv", DEFAULT_TIME_ZONE), "reporte-ejecutivo-20260601-20261130.csv");
});

void test("R4: el CSV de un no miembro es Forbidden sin encolar; tambien el del administrador del sistema", async () => {
    const w = await reportsWorld();
    const pool = recordingPool(new InlineComputePool());
    const exporter = exporterFor(w, pool);
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => exporter.execute({ context: w.people.outsider, groupId, period, format: "csv" }),
            ForbiddenError,
        );
    }
    for (const groupId of [DEMO_GROUP_ID, randomUUID()]) {
        await assert.rejects(
            () => exporter.execute({ context: w.people.globalAdmin, groupId, period, format: "csv" }),
            ForbiddenError,
        );
    }
    assert.deepEqual(pool.runs, []);
});

void test("R2/R8: el CSV de un hogar vacio lleva la nota; los topes de filas y bytes responden 422", async () => {
    const w = await reportsWorld();
    const base = { context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "csv" } as const;
    const empty = await exporterFor(w, new InlineComputePool()).execute(base);
    assert.ok(Buffer.from(empty.bytes).toString("utf8").includes("Sin datos en el periodo"));
    await seedExportData(w);
    const { bytes } = await exporterFor(w, new InlineComputePool()).execute(base);
    const exact = await exporterFor(w, new InlineComputePool(), { maxBytes: bytes.length }).execute(base);
    assert.equal(exact.bytes.length, bytes.length);
    await assert.rejects(
        () => exporterFor(w, new InlineComputePool(), { maxBytes: bytes.length - 1 }).execute(base),
        UnprocessableEntityError,
    );
    const rejected = recordingPool(new InlineComputePool());
    await assert.rejects(() => exporterFor(w, rejected, { maxRows: 1 }).execute(base), UnprocessableEntityError);
    assert.deepEqual(rejected.exports, []);
});

void test("R8: un ComputeError del pool sube sin envolver tambien en CSV", async () => {
    const w = await reportsWorld();
    const error = new ComputeTimeoutError();
    const exporter = exporterFor(w, recordingPool(new InlineComputePool(), error));
    await assert.rejects(
        () => exporter.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period, format: "csv" }),
        (thrown: unknown) => thrown === error,
    );
});
