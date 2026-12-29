import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startEntitiesApp, withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { readPdfText } from "./support/export-readers.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { joinByInvitation } from "./support/invitations.js";

void test("R14: registro, login, hogar y gasto por HTTP real dan los reportes esperados, 401 sin token y 403 ajeno", async () => {
    const app = await startEntitiesApp();
    const call = async (method: string, path: string, token?: string, body?: unknown) => {
        const response = await app.send(method, path, { token, body });
        const text = await response.text();
        return { status: response.status, body: (text ? JSON.parse(text) : {}) as Body };
    };
    try {
        const password = "Clave-Centinela-1234";
        const join = async (email: string) => {
            const registered = await call("POST", "/api/v1/auth/register", undefined, {
                email,
                password,
                name: email.split("@")[0],
            });
            assert.equal(registered.status, 201, JSON.stringify(registered.body));
            const login = await call("POST", "/api/v1/auth/login", undefined, { email, password });
            const token = String(login.body.accessToken);
            const me = await call("GET", "/api/v1/auth/me", token);
            return { token, id: ((me.body.data ?? me.body) as { id: string }).id };
        };
        const ana = await join("ana-reportes@example.com");
        const beto = await join("beto-reportes@example.com");
        const ajeno = await join("ajeno-reportes@example.com");
        const group = await call("POST", "/api/v1/grupohogares", ana.token, { name: "Casa" });
        const groupId = String(group.body.id);
        await joinByInvitation(
            (path, body) => call("POST", path, ana.token, body),
            (path, body) => call("POST", path, beto.token, body),
            groupId,
        );
        const categoryId = await app.firstCategoryId();
        const expense = await call("POST", "/api/v1/gastos", ana.token, {
            groupId,
            categoryId,
            description: "Super",
            amountInCents: 900,
            date: "2026-11-05T12:00:00Z",
            split: [
                { userId: ana.id, amountInCents: 600 },
                { userId: beto.id, amountInCents: 300 },
            ],
        });
        assert.equal(expense.status, 201, JSON.stringify(expense.body));

        const query = `grupo=${groupId}&mes=2026-11`;
        const balance = await call("GET", `/api/v1/reportes/balance?${query}`, beto.token);
        assert.equal(balance.status, 200);
        const household = (balance.body.data as Body).household as Body;
        assert.deepEqual(household.members, [
            { userId: ana.id, netInCents: 300 },
            { userId: beto.id, netInCents: -300 },
        ]);
        const distribution = await call("GET", `/api/v1/reportes/distribucion-gastos?${query}`, ana.token);
        assert.equal(distribution.status, 200);
        assert.equal((((distribution.body.data as Body).household as Body).byCategory as Body[])[0].totalInCents, 900);
        const analytics = await call("GET", `/api/v1/reportes/analitica?${query}`, beto.token);
        assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
        const analyticsData = analytics.body.data as Body;
        assert.deepEqual(
            (analyticsData.series as Body[]).map((row) => row.totalInCents),
            [900],
        );
        assert.deepEqual((analyticsData.debts as Body).edges, [
            { debtorId: beto.id, creditorId: ana.id, amountInCents: 300 },
        ]);

        const download = async (format: "excel" | "pdf", token: string) => {
            const response = await app.send("GET", `/api/v1/reportes/exportar/${format}?${query}`, { token });
            return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
        };
        const excel = await download("excel", beto.token);
        assert.equal(excel.response.status, 200);
        assert.equal(
            excel.response.headers.get("content-type"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
        assert.deepEqual([...excel.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
        const pdf = await download("pdf", ana.token);
        assert.equal(pdf.response.status, 200);
        assert.equal(pdf.response.headers.get("content-type"), "application/pdf");
        assert.match(
            pdf.response.headers.get("content-disposition") ?? "",
            /^attachment; filename="reporte-ejecutivo-20261101-20261130\.pdf"$/,
        );
        assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
        assert.ok(readPdfText(pdf.bytes).lines.includes("$9.00"));
        assert.equal((await download("pdf", ajeno.token)).response.status, 403);
        assert.equal((await download("excel", ajeno.token)).response.status, 403);
        for (const path of ["/api/v1/reportes/exportar/csv"]) {
            const csv = await app.send("GET", `${path}?${query}`, { token: beto.token });
            assert.equal(csv.status, 200);
            assert.equal(csv.headers.get("content-type"), "text/csv; charset=utf-8");
            const bytes = new Uint8Array(await csv.arrayBuffer());
            assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
            assert.ok(Buffer.from(bytes).toString("utf8").includes("\r\n"));
            assert.equal((await app.send("GET", `${path}?${query}`, { token: ajeno.token })).status, 403);
        }

        for (const report of [
            "balance",
            "distribucion-gastos",
            "gasto-vs-presupuesto",
            "analitica",
            "exportar/excel",
            "exportar/pdf",
            "exportar/csv",
        ]) {
            assert.equal((await call("GET", `/api/v1/reportes/${report}?${query}`)).status, 401);
            assert.equal((await call("GET", `/api/v1/reportes/${report}?${query}`, ajeno.token)).status, 403);
        }
    } finally {
        await app.close();
    }
});

void test("R14: el administrador del sistema recibe 403 con un hogar ajeno o inexistente", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        for (const report of ["balance", "distribucion-gastos", "gasto-vs-presupuesto", "analitica"]) {
            assert.equal((await w.get(report, w.adminGlobal, undefined, randomUUID())).status, 403);
            assert.equal((await w.get(report, w.adminGlobal)).status, 403);
        }
        for (const format of ["excel", "pdf"] as const) {
            assert.equal((await w.download(format, w.adminGlobal, undefined, randomUUID())).status, 403);
            assert.equal((await w.download(format, w.adminGlobal)).status, 403);
        }
    });
});
