import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
};

function parameters(path: string): Record<string, Json> {
    const list = doc.paths[path].get.parameters as Json[];
    return Object.fromEntries(list.map((parameter) => [String(parameter.name), parameter]));
}

void test("R10: /presupuestos documenta GET y POST con sus códigos y sin detalle", () => {
    for (const path of ["/presupuestos"]) {
        assert.deepEqual(Object.keys(doc.paths[path]).sort(), ["get", "post"], path);
        assert.deepEqual(
            Object.keys(doc.paths[path].get.responses as Json).sort(),
            ["200", "400", "401", "403", "404", "405", "default"],
            path,
        );
        assert.deepEqual(
            Object.keys(doc.paths[path].post.responses as Json).sort(),
            ["201", "400", "401", "403", "404", "405", "409", "413", "415", "422", "default"],
            path,
        );
        assert.equal(doc.paths[`${path}/{id}`], undefined);
    }
});

void test("R10: los parámetros del listado de presupuestos coinciden con el contrato", () => {
    const params = parameters("/presupuestos");
    assert.deepEqual(Object.keys(params).sort(), ["categoria", "grupo", "limit", "mes", "order", "page", "sortBy"]);
    assert.equal(params.grupo.required, true);
    for (const name of ["categoria", "mes", "sortBy", "order", "page", "limit"]) {
        assert.equal(params[name].required, false, name);
    }
    assert.deepEqual((params.sortBy.schema as Json).default, "periodStart");
});

void test("R10: Budget, BudgetPage y CreateBudgetRequest están en components y las operaciones tienen su operationId", () => {
    const { schemas } = doc.components;
    assert.deepEqual(Object.keys(schemas.Budget.properties as Json).sort(), [
        "categoryId",
        "createdAt",
        "createdBy",
        "groupId",
        "id",
        "limitAmountInCents",
        "periodEnd",
        "periodStart",
    ]);
    assert.ok(schemas.BudgetPage);
    const request = schemas.CreateBudgetRequest;
    assert.equal(request.additionalProperties, false);
    assert.deepEqual((request.required as string[]).sort(), [
        "categoryId",
        "groupId",
        "limitAmountInCents",
        "periodEnd",
        "periodStart",
    ]);
    const ids = OPENAPI_OPERATIONS.filter((operation) => operation.path.endsWith("presupuestos")).map(
        (operation) => operation.operationId,
    );
    assert.deepEqual(ids, ["listBudgets", "createBudget"]);
});

void test("R10: /categoriagastos es de solo lectura y conserva el parámetro q", () => {
    assert.deepEqual(
        OPENAPI_OPERATIONS.filter((operation) => operation.path.startsWith("/categoriagastos")).map(
            (operation) => operation.method,
        ),
        ["get", "get"],
    );
    const q = parameters("/categoriagastos").q;
    assert.equal(q.required, false);
    assert.deepEqual([(q.schema as Json).minLength, (q.schema as Json).maxLength], [1, 100]);
});
