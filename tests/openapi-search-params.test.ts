import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { AUDIT_SORTABLE } from "../src/presentation/schemas/audit-schemas.js";
import { BUDGET_SORTABLE } from "../src/presentation/schemas/budget-schemas.js";
import { CATEGORY_SORTABLE } from "../src/presentation/schemas/category-schemas.js";
import { EVENT_SORTABLE } from "../src/presentation/schemas/event-schemas.js";
import { EXPENSE_SORTABLE } from "../src/presentation/schemas/expense-schemas.js";
import { GROUP_SORTABLE } from "../src/presentation/schemas/group-schemas.js";
import { MOVEMENT_SORTABLE } from "../src/presentation/schemas/movement-schemas.js";
import { PARTICIPATION_SORTABLE } from "../src/presentation/schemas/participation-schemas.js";
import { SETTLEMENT_SORTABLE } from "../src/presentation/schemas/settlement-schemas.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as { paths: Record<string, Record<string, Json>> };

function parameters(path: string): Record<string, Json> {
    const list = doc.paths[path].get.parameters as Json[];
    return Object.fromEntries(list.map((parameter) => [String(parameter.name), parameter]));
}

const LISTS: [string, readonly string[]][] = [
    ["/gastos", EXPENSE_SORTABLE],
    ["/eventos", EVENT_SORTABLE],
    ["/audit-logs", AUDIT_SORTABLE],
    ["/liquidacionpagos", SETTLEMENT_SORTABLE],
    ["/liquidaciones", SETTLEMENT_SORTABLE],
    ["/participaciongastos", PARTICIPATION_SORTABLE],
    ["/grupohogares", GROUP_SORTABLE],
    ["/categoriagastos", CATEGORY_SORTABLE],
    ["/categories", CATEGORY_SORTABLE],
    ["/items", CATEGORY_SORTABLE],
    ["/presupuestos", BUDGET_SORTABLE],
    ["/budgets", BUDGET_SORTABLE],
    ["/accounts/{accountId}/movements", MOVEMENT_SORTABLE],
];

void test("los enums de sortBy documentados son exactamente la lista blanca de cada esquema", () => {
    for (const [path, sortable] of LISTS) {
        const sortBy = parameters(path).sortBy.schema as Json;
        assert.deepEqual(sortBy.enum, sortable, path);
        assert.deepEqual((parameters(path).order.schema as Json).enum, ["ASC", "DESC", "asc", "desc"], path);
    }
});

void test("gastos y liquidaciones documentan grupo obligatorio y los filtros nuevos", () => {
    const expenses = parameters("/gastos");
    assert.equal(expenses.grupo.required, true);
    for (const name of ["categoria", "mes", "from", "to", "page", "limit"]) {
        assert.equal(expenses[name].required, false, name);
    }
    assert.equal(expenses.groupId, undefined);
    assert.equal(expenses.categoryId, undefined);
    for (const path of ["/liquidacionpagos", "/liquidaciones"]) {
        const settlements = parameters(path);
        assert.equal(settlements.grupo.required, true, path);
        assert.deepEqual((settlements.pendiente.schema as Json).enum, ["true", "false"], path);
        for (const name of ["status", "fromUserId", "toUserId"]) assert.equal(settlements[name].required, false, path);
    }
    assert.equal(parameters("/participaciongastos").expenseId.required, true);
});

void test("los listados declaran 400 en lugar de 422 para una query inválida", () => {
    for (const [path] of [...LISTS, ["/usuarios"]]) {
        const responses = doc.paths[path].get.responses as Json;
        assert.ok(Object.hasOwn(responses, "400"), path);
        assert.ok(!Object.hasOwn(responses, "422"), path);
    }
});

void test("las doce operaciones de alias se documentan con operationId propio y la misma etiqueta", () => {
    const original = OPENAPI_OPERATIONS.filter((operation) => operation.path.startsWith("/liquidacionpagos"));
    const alias = OPENAPI_OPERATIONS.filter(
        (operation) => operation.path.startsWith("/liquidaciones") && operation.operationId !== "settleDebt",
    );
    assert.equal(alias.length, 12);
    assert.deepEqual(
        alias.map((operation) => operation.operationId),
        original.map((operation) => `${operation.operationId}Alias`),
    );
    for (const operation of alias) {
        assert.equal(operation.tag, "Liquidaciones");
        assert.match(operation.summary, /alias de \/liquidacionpagos/);
    }
    const ids = OPENAPI_OPERATIONS.map((operation) => operation.operationId);
    assert.equal(new Set(ids).size, ids.length);
});

void test("el listado de movimientos documenta filtros opcionales, enums de dominio y la página MovementPage", () => {
    const path = "/accounts/{accountId}/movements";
    const movements = parameters(path);
    for (const name of ["page", "limit", "sortBy", "order", "type", "category", "from", "to"]) {
        assert.equal(movements[name].required, false, name);
    }
    assert.deepEqual((movements.type.schema as Json).enum, ["INCOME", "EXPENSE", "TRANSFER"]);
    assert.deepEqual((movements.category.schema as Json).enum, [
        "GROCERIES",
        "RENT",
        "TRANSPORT",
        "UTILITIES",
        "ENTERTAINMENT",
        "OTHER",
    ]);
    const operation = doc.paths[path].get as { responses: Record<string, Json>; description: string };
    const schema = (operation.responses["200"].content as Record<string, { schema: Json }>)["application/json"].schema;
    assert.equal(schema.$ref, "#/components/schemas/MovementPage");
    assert.deepEqual(Object.keys(operation.responses).sort(), ["200", "400", "401", "404", "405", "default"]);
    assert.doesNotMatch(operation.description, /sin paginar/i);
});
