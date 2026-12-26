import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { MOVEMENT_SORTABLE } from "../src/presentation/schemas/movement-schemas.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
};

const codes = (entry: Json): string[] =>
    Object.keys(entry.responses as Json)
        .filter((code) => code !== "default")
        .sort();
const parametersOf = (entry: Json): Record<string, Json> =>
    Object.fromEntries((entry.parameters as Json[]).map((parameter) => [String(parameter.name), parameter]));

void test("R17: GET /movimientos declara tag, operationId, parametros derivados del esquema y errores 400, 401, 404 y 405", () => {
    const operation = OPENAPI_OPERATIONS.find((entry) => entry.path === "/movimientos");
    assert.ok(operation);
    assert.deepEqual(
        [operation.method, operation.tag, operation.operationId],
        ["get", "Movimientos", "listAllMovements"],
    );
    const entry = doc.paths["/movimientos"].get;
    assert.deepEqual(entry.security, [{ bearerAuth: [] }]);
    assert.deepEqual(codes(entry), ["200", "400", "401", "404", "405"]);
    const parameters = parametersOf(entry);
    assert.deepEqual(Object.keys(parameters).sort(), [
        "accountIds",
        "category",
        "from",
        "includeTotals",
        "limit",
        "order",
        "page",
        "q",
        "sortBy",
        "to",
        "type",
    ]);
    assert.equal((parameters.limit.schema as Json).default, 50);
    assert.equal((parameters.limit.schema as Json).maximum, 200);
    assert.equal((parameters.page.schema as Json).maximum, 10000);
    assert.deepEqual((parameters.sortBy.schema as Json).enum, MOVEMENT_SORTABLE);
    assert.equal(parameters.accountIds.required, false);
    const success = (entry.responses as Record<string, Json>)["200"];
    assert.deepEqual(((success.content as Json)["application/json"] as { schema: Json }).schema, {
        $ref: "#/components/schemas/GlobalMovementPage",
    });
    assert.deepEqual(((success.headers as Json)["Cache-Control"] as { schema: Json }).schema.enum, ["no-store"]);
});

void test("R17: GET /cuentas/{id}/ciclos declara cutOffDate, page, limit y los errores 400, 401, 404, 405 y 409", () => {
    const operation = OPENAPI_OPERATIONS.find((entry) => entry.path === "/cuentas/{id}/ciclos");
    assert.ok(operation);
    assert.deepEqual(
        [operation.method, operation.tag, operation.operationId],
        ["get", "Cuentas", "getStatementCycleView"],
    );
    const entry = doc.paths["/cuentas/{id}/ciclos"].get;
    assert.deepEqual(codes(entry), ["200", "400", "401", "404", "405", "409"]);
    const parameters = (entry.parameters as Json[]).map((parameter) => [parameter.name, parameter.in]);
    assert.deepEqual(parameters.sort(), [
        ["cutOffDate", "query"],
        ["id", "path"],
        ["limit", "query"],
        ["page", "query"],
    ]);
    assert.equal(parametersOf(entry).cutOffDate.required, false);
    assert.equal((parametersOf(entry).cutOffDate.schema as Json).format, "date");
});

void test("R7: las dos operaciones documentan que una transferencia aparece en ambas cuentas y una vez en el listado global", () => {
    const global = String(doc.paths["/movimientos"].get.description);
    const perAccount = String(doc.paths["/cuentas/{accountId}/movimientos"].get.description);
    for (const description of [global, perAccount]) {
        assert.match(description, /transferencia aparece en la lista de ambas cuentas/);
        assert.match(description, /origen y destino/);
    }
    assert.match(global, /una sola vez/);
    const item = doc.components.schemas.GlobalMovement;
    assert.deepEqual((item.allOf as Json[])[0], { $ref: "#/components/schemas/Movement" });
    const extra = (item.allOf as Json[])[1];
    assert.deepEqual(Object.keys(extra.properties as Json).sort(), ["accountName", "destinationAccountName"]);
    assert.deepEqual(extra.required, ["accountName", "destinationAccountName"]);
});

void test("R17: el texto explica orden, ventana de offset, regla de ciclo y ventana de navegacion", () => {
    const global = String(doc.paths["/movimientos"].get.description);
    assert.match(global, /orden de inserción/);
    assert.match(global, /20000/);
    assert.match(global, /from.*to/);
    const view = String(doc.paths["/cuentas/{id}/ciclos"].get.description);
    assert.match(view, /statementCutOffFor/);
    assert.match(view, /24 ciclos hacia atrás y 12 hacia adelante/);
    assert.match(view, /cycleTotalInCents/);
    assert.match(view, /409/);
});

void test("R17: los esquemas de la vista por ciclo declaran sus campos y referencias existentes", () => {
    const { schemas } = doc.components;
    assert.deepEqual((schemas.StatementCycleView.required as string[]).sort(), [
        "accountId",
        "accountName",
        "cycle",
        "data",
        "limit",
        "next",
        "page",
        "previous",
        "projected",
        "total",
        "totalPages",
        "totals",
    ]);
    assert.deepEqual((schemas.CycleTotals.required as string[]).sort(), [
        "chargesCount",
        "chargesInCents",
        "creditsCount",
        "creditsInCents",
        "cycleTotalInCents",
        "owedFromChargesInCents",
        "owedFromProjectedInCents",
        "owedToMeInCents",
        "ownShareInCents",
        "payableInCents",
        "projectedCount",
        "projectedInCents",
        "statementBalanceInCents",
        "statementPaidInCents",
    ]);
    assert.deepEqual((schemas.ProjectedItem.required as string[]).sort(), [
        "amountInCents",
        "date",
        "description",
        "installmentNumber",
        "kind",
        "occurrenceStatus",
        "owedToMeInCents",
        "projected",
        "sourceId",
        "totalInstallments",
    ]);
    const item = schemas.ProjectedItem.properties as Record<string, Json>;
    assert.deepEqual(item.occurrenceStatus.enum, ["OVERDUE", "UPCOMING", null]);
    assert.equal(item.occurrenceStatus.nullable, true);
    assert.deepEqual(item.kind.enum, ["INSTALLMENT", "RECURRING_PAYMENT"]);
    const properties = schemas.StatementCycleView.properties as Record<string, Json>;
    assert.deepEqual(properties.data.items, { $ref: "#/components/schemas/CycleMovement" });
    assert.deepEqual(properties.totals, { $ref: "#/components/schemas/CycleTotals" });
    for (const name of ["CycleMovement", "GlobalMovementPage", "Posting", "Movement"]) assert.ok(schemas[name], name);
});
