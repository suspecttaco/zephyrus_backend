import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";

const doc: unknown = buildOpenApiDocument();

function at(root: unknown, ...path: string[]): unknown {
    let current = root;
    for (const key of path) {
        if (typeof current !== "object" || current === null) return undefined;
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

interface Parameter {
    name: string;
    in: string;
    required: boolean;
    schema: Record<string, unknown>;
    description?: string;
}

const OPERATIONS = [
    ["/reportes/balance", "getBalanceReport", "BalanceReport"],
    ["/reportes/distribucion-gastos", "getDistributionReport", "DistributionReport"],
    ["/reportes/gasto-vs-presupuesto", "getBudgetReport", "BudgetReport"],
    ["/reportes/analitica", "getAnalyticsReport", "AnalyticsReport"],
] as const;

void test("R13: las cuatro operaciones estan documentadas, protegidas, con etiqueta Reportes y solo con GET", () => {
    for (const [path, operationId, schema] of OPERATIONS) {
        const operation = at(doc, "paths", path, "get");
        assert.deepEqual(Object.keys(at(doc, "paths", path) as object), ["get"]);
        assert.equal(at(operation, "operationId"), operationId);
        assert.deepEqual(at(operation, "tags"), ["Reportes"]);
        assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
        assert.equal(OPENAPI_OPERATIONS.filter((candidate) => candidate.path === path).length, 1);
        assert.equal(
            at(operation, "responses", "200", "content", "application/json", "schema", "$ref"),
            `#/components/schemas/${schema}`,
        );
        assert.deepEqual(at(operation, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
    }
    const tags = (at(doc, "tags") as { name: string }[]).map((tag) => tag.name);
    assert.ok(tags.includes("Reportes"));
});

void test("R13: documentan 200, 400, 401, 403, 404, 405, 422, 503 y 504 mas default", () => {
    for (const [path] of OPERATIONS) {
        const operation = at(doc, "paths", path, "get");
        assert.deepEqual(Object.keys(at(operation, "responses") as object).sort(), [
            "200",
            "400",
            "401",
            "403",
            "404",
            "405",
            "422",
            "503",
            "504",
            "default",
        ]);
        assert.equal(at(operation, "responses", "503", "$ref"), "#/components/responses/ServiceUnavailable");
        assert.equal(at(operation, "responses", "504", "$ref"), "#/components/responses/GatewayTimeout");
    }
    const code = at(doc, "components", "schemas", "Error", "properties", "error", "properties", "code", "enum");
    assert.ok((code as string[]).includes("gateway_timeout"));
    assert.equal(
        at(doc, "components", "responses", "ServiceUnavailable", "headers", "Retry-After", "schema", "type"),
        "integer",
    );
});

void test("R13: los parametros son grupo obligatorio y mes, from y to opcionales con descripcion", () => {
    for (const [path] of OPERATIONS) {
        const list = at(doc, "paths", path, "get", "parameters") as Parameter[];
        assert.deepEqual(list.map((param) => param.name).sort(), ["from", "grupo", "mes", "to"]);
        assert.ok(
            list.every((param) => param.in === "query" && param.description),
            path,
        );
        assert.deepEqual(
            list.filter((param) => param.required).map((param) => param.name),
            ["grupo"],
        );
    }
});

void test("R13: la descripcion aclara privacidad de personal, saldo vigente, filtros y errores", () => {
    const balance = String(at(doc, "paths", "/reportes/balance", "get", "description"));
    assert.match(balance, /únicamente las cuentas y movimientos del solicitante/);
    assert.match(balance, /estado vigente/);
    assert.match(balance, /asOf/);
    assert.match(balance, /mes en curso/);
    assert.match(balance, /422/);
    assert.match(balance, /Retry-After: 1/);
    assert.match(
        String(at(doc, "paths", "/reportes/gasto-vs-presupuesto", "get", "description")),
        /periodo propio del presupuesto/,
    );
});

void test("R12: analitica documenta la ventana de 6 meses, debts vigente e independiente, meses completos y ausencia de datos personales", () => {
    const description = String(at(doc, "paths", "/reportes/analitica", "get", "description"));
    assert.match(description, /últimos 6 meses calendario/);
    assert.match(description, /estado vigente de saldos_cruzados, independiente de la ventana/);
    assert.match(description, /no incluye datos personales/);
    assert.match(description, /`complete`/);
    assert.match(description, /regresión lineal/);
    assert.match(description, /422/);
    assert.match(description, /Retry-After: 1/);
    const schema = at(doc, "components", "schemas", "AnalyticsReport", "properties", "data") as Schema;
    assert.deepEqual(schema.required, ["groupId", "asOf", "period", "series", "summary", "trend", "members", "debts"]);
    assert.equal("personal" in (schema.properties ?? {}), false);
});

interface Schema {
    required?: string[];
    properties?: Record<string, Schema>;
    items?: Schema;
}

function assertMatchesSchema(schema: Schema, value: unknown, where: string): void {
    if (Array.isArray(value)) {
        for (const item of value) if (schema.items) assertMatchesSchema(schema.items, item, `${where}[]`);
        return;
    }
    if (typeof value !== "object" || value === null) return;
    const keys = Object.keys(value);
    assert.deepEqual([...keys].sort(), [...(schema.required ?? [])].sort(), where);
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
        assertMatchesSchema(child, (value as Record<string, unknown>)[key], `${where}.${key}`);
    }
}

void test("R13: el cuerpo real de cada reporte coincide con las llaves del esquema documentado", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await w.budget({ limitAmountInCents: 1000 });
        await w.spend({ amountInCents: 500, shares: [[w.beto, 200]] });
        await w.account(w.ana, { name: "Debito", balanceInCents: 100 });
        for (const [path, , schemaName] of OPERATIONS) {
            const report = path.split("/").pop() ?? "";
            const reply = await w.get(report, w.ana);
            assert.equal(reply.status, 200);
            const schema = at(doc, "components", "schemas", schemaName) as Schema;
            assert.deepEqual(schema.required, ["data"]);
            assertMatchesSchema(schema, reply.body, schemaName);
        }
    });
});

void test("R13: un cuerpo con claves de mas o de menos no coincide con el esquema (control negativo)", () => {
    const schema = at(doc, "components", "schemas", "BudgetReport") as Schema;
    const body: Body = { data: { groupId: "x" } };
    assert.throws(() => {
        assertMatchesSchema(schema, body, "BudgetReport");
    });
});

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const EXPORTS = [
    ["/reportes/exportar/excel", "exportExcelReport", XLSX_TYPE],
    ["/reportes/exportar/pdf", "exportPdfReport", "application/pdf"],
] as const;

const CSV_EXPORTS = [["/reportes/exportar/csv", "exportCsvReport"]] as const;

void test("R9: la ruta CSV esta documentada con text/csv, cabeceras y descripcion", () => {
    for (const [path, operationId] of CSV_EXPORTS) {
        const operation = at(doc, "paths", path, "get");
        assert.equal(at(operation, "operationId"), operationId);
        assert.deepEqual(at(operation, "tags"), ["Reportes"]);
        assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
        const success = at(operation, "responses", "200");
        assert.deepEqual(Object.keys(at(success, "content") as object), ["text/csv"]);
        assert.deepEqual(at(success, "content", "text/csv", "schema"), { type: "string" });
        assert.deepEqual(at(success, "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
        assert.equal(at(success, "headers", "Content-Length", "schema", "type"), "integer");
        assert.match(String(at(success, "headers", "Content-Disposition", "schema", "pattern")), /csv/);
        assert.deepEqual(Object.keys(at(operation, "responses") as object).sort(), [
            "200",
            "400",
            "401",
            "403",
            "404",
            "405",
            "422",
            "503",
            "504",
            "default",
        ]);
        const description = String(at(operation, "description"));
        for (const fragment of ["BOM", "RFC 4180", "apóstrofo", "Resumen", "Deudas", "5 MiB", "no se cachea"]) {
            assert.ok(description.includes(fragment), fragment);
        }
        assert.deepEqual(
            at(operation, "parameters"),
            at(doc, "paths", "/reportes/exportar/excel", "get", "parameters"),
        );
    }
});

void test("R13: las dos exportaciones están documentadas con respuesta binaria bajo el tipo exacto y sus cabeceras", () => {
    for (const [path, operationId, contentType] of EXPORTS) {
        const operation = at(doc, "paths", path, "get");
        assert.deepEqual(Object.keys(at(doc, "paths", path) as object), ["get"]);
        assert.equal(at(operation, "operationId"), operationId);
        assert.deepEqual(at(operation, "tags"), ["Reportes"]);
        assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
        assert.equal(OPENAPI_OPERATIONS.filter((candidate) => candidate.path === path).length, 1);
        const success = at(operation, "responses", "200");
        assert.deepEqual(Object.keys(at(success, "content") as object), [contentType]);
        assert.deepEqual(at(success, "content", contentType, "schema"), { type: "string", format: "binary" });
        assert.equal(at(success, "content", "application/json"), undefined);
        assert.deepEqual(at(success, "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
        assert.equal(at(success, "headers", "Content-Length", "schema", "type"), "integer");
        assert.match(
            String(at(success, "headers", "Content-Disposition", "description")),
            /reporte-ejecutivo-AAAAMMDD/,
        );
    }
});

void test("R13: las exportaciones documentan 400, 401, 403, 404, 405, 422, 503 y 504 por referencia", () => {
    for (const [path] of EXPORTS) {
        const operation = at(doc, "paths", path, "get");
        assert.deepEqual(Object.keys(at(operation, "responses") as object).sort(), [
            "200",
            "400",
            "401",
            "403",
            "404",
            "405",
            "422",
            "503",
            "504",
            "default",
        ]);
        for (const status of ["400", "401", "403", "404", "405", "422", "503", "504"]) {
            assert.match(String(at(operation, "responses", status, "$ref")), /^#\/components\/responses\//);
        }
    }
});

void test("R13: las exportaciones usan los parámetros de analítica con la ventana de 6 meses", () => {
    for (const [path] of EXPORTS) {
        const list = at(doc, "paths", path, "get", "parameters") as Parameter[];
        assert.deepEqual(list.map((param) => param.name).sort(), ["from", "grupo", "mes", "to"]);
        assert.deepEqual(
            list.filter((param) => param.required).map((param) => param.name),
            ["grupo"],
        );
        assert.match(String(at(doc, "paths", path, "get", "description")), /últimos 6 meses calendario/);
    }
});

void test("R13: la descripción de las exportaciones enumera hojas o secciones, privacidad, topes y ausencia de caché", () => {
    const excel = String(at(doc, "paths", "/reportes/exportar/excel", "get", "description"));
    for (const sheet of ["Resumen", "Balance", "Distribución", "Presupuesto", "Analítica", "Deudas"]) {
        assert.ok(excel.includes(`\`${sheet}\``), sheet);
    }
    const pdf = String(at(doc, "paths", "/reportes/exportar/pdf", "get", "description"));
    for (const section of [
        "Resumen ejecutivo",
        "Balance del hogar",
        "Distribución del gasto",
        "Deudas netas simplificadas",
    ]) {
        assert.ok(pdf.includes(section), section);
    }
    assert.match(pdf, /Latin-1/);
    for (const text of [excel, pdf]) {
        assert.match(text, /no incluye cuentas, saldos ni movimientos personales/);
        assert.match(text, /nunca por correo/);
        assert.match(text, /100,000 filas de hechos/);
        assert.match(text, /5,000 filas/);
        assert.match(text, /5 MiB/);
        assert.match(text, /el archivo en sí no se cachea/);
        assert.match(text, /Allow: GET/);
        assert.match(text, /Retry-After: 1/);
    }
});

void test("R13: el documento con respuestas binarias sigue validando con el validador OpenAPI", async () => {
    const { Validator } = await import("@seriousme/openapi-schema-validator");
    const result = await new Validator().validate(doc as never);
    assert.equal(result.valid, true, JSON.stringify(result));
});

void test("R13: la respuesta real de cada exportación coincide con el tipo y las cabeceras documentados", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        for (const [path, , contentType] of EXPORTS) {
            const reply = await w.download(path.endsWith("excel") ? "excel" : "pdf", w.ana);
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("content-type"), contentType);
            const documented = Object.keys(at(doc, "paths", path, "get", "responses", "200", "headers") as object).map(
                (name) => name.toLowerCase(),
            );
            for (const name of documented) assert.notEqual(reply.headers.get(name), null, name);
        }
    });
});

const PERSONAL_OPERATIONS = [
    ["/reportes/personal/balance", "getPersonalBalanceReport", "PersonalBalanceReport", [], ["503", "504"]],
    [
        "/reportes/personal/distribucion-gastos",
        "getPersonalDistributionReport",
        "PersonalDistributionReport",
        ["from", "mes", "to"],
        ["422", "503", "504"],
    ],
] as const;

void test("R15: las rutas personales estan documentadas sin grupo, sin 403 ni 404 y con su esquema", () => {
    for (const [path, operationId, schema, parameters, extra] of PERSONAL_OPERATIONS) {
        const operation = at(doc, "paths", path, "get");
        assert.deepEqual(Object.keys(at(doc, "paths", path) as object), ["get"]);
        assert.equal(at(operation, "operationId"), operationId);
        assert.deepEqual(at(operation, "tags"), ["Reportes"]);
        assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
        assert.equal(
            at(operation, "responses", "200", "content", "application/json", "schema", "$ref"),
            `#/components/schemas/${schema}`,
        );
        assert.deepEqual(at(operation, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
        assert.deepEqual(
            Object.keys(at(operation, "responses") as object).sort(),
            ["200", "400", "401", "405", ...extra, "default"].sort(),
        );
        const list = (at(operation, "parameters") ?? []) as Parameter[];
        assert.deepEqual(list.map((param) => param.name).sort(), [...parameters]);
        assert.ok(list.every((param) => !param.required && param.description));
    }
    const personal = (name: string) =>
        at(doc, "components", "schemas", name, "properties", "data", "properties", "personal");
    assert.deepEqual(personal("PersonalBalanceReport"), personal("BalanceReport"));
    assert.deepEqual(personal("PersonalDistributionReport"), personal("DistributionReport"));
});

void test("R14: GET /reportes/mensual esta documentado con parametros mes y grupo opcionales, esquema cerrado y sin 503 ni 504", () => {
    const operation = at(doc, "paths", "/reportes/mensual", "get");
    assert.deepEqual(Object.keys(at(doc, "paths", "/reportes/mensual") as object), ["get"]);
    assert.equal(at(operation, "operationId"), "getMonthlyReport");
    assert.deepEqual(at(operation, "tags"), ["Reportes"]);
    assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
    assert.deepEqual(Object.keys(at(operation, "responses") as object).sort(), [
        "200",
        "400",
        "401",
        "403",
        "404",
        "405",
        "422",
        "default",
    ]);
    assert.deepEqual(at(operation, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
    const list = at(operation, "parameters") as Parameter[];
    assert.deepEqual(list.map((param) => param.name).sort(), ["grupo", "mes"]);
    assert.ok(list.every((param) => param.in === "query" && !param.required && param.description));

    const schemas = at(doc, "components", "schemas") as Record<string, unknown>;
    const report = at(schemas, "MonthlyReport", "properties", "data") as {
        required: string[];
        properties: Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(report.properties).sort(), report.required.slice().sort());
    assert.equal(at(schemas, "MonthlyReport", "additionalProperties"), false);
    assert.equal(at(report, "additionalProperties"), false);
    assert.equal(at(report, "properties", "cards", "items", "additionalProperties"), false);
    assert.equal(at(report, "properties", "byPerson", "items", "additionalProperties"), false);
    assert.equal(
        at(report, "properties", "cardPayments", "properties", "payments", "items", "additionalProperties"),
        false,
    );
    assert.deepEqual(report.required.slice().sort(), [
        "byAccount",
        "byCategory",
        "byPerson",
        "cardPayments",
        "cards",
        "cashLoansInCents",
        "from",
        "loanRepaymentsInCents",
        "month",
        "netAfterReimbursementsInCents",
        "netCashInCents",
        "netInCents",
        "reimbursementsInCents",
        "timeZone",
        "to",
        "totalExpensesInCents",
        "totalIncomeInCents",
    ]);
    const description = String(at(operation, "description"));
    for (const mention of [
        "America/Mexico_City",
        "transferencias",
        "abonos",
        "byPerson",
        "422",
        "no al cierre del mes",
    ]) {
        assert.ok(description.includes(mention), mention);
    }
});
