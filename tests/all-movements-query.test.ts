import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseSearchQuery } from "../src/presentation/request-validation.js";
import { globalMovementListQuerySchema } from "../src/presentation/schemas/all-movements-schemas.js";
import { statementCycleQuerySchema } from "../src/presentation/schemas/statement-cycle-schemas.js";

function parse(query: Record<string, unknown>) {
    return parseSearchQuery(globalMovementListQuerySchema, query);
}

function failure(query: Record<string, unknown>): RequestValidationError["details"] {
    try {
        parse(query);
    } catch (error) {
        assert.ok(error instanceof RequestValidationError, "se esperaba RequestValidationError");
        return error.details;
    }
    assert.fail(`la consulta ${JSON.stringify(query)} debia fallar`);
}

void test("R4: los valores por omision son page 1, limit 50, date desc y sin filtros", () => {
    const query = parse({});
    assert.equal(query.page, 1);
    assert.equal(query.limit, 50);
    assert.equal(query.sortBy, "date");
    assert.equal(query.order, "desc");
    assert.equal(query.accountIds, undefined);
});

void test("R4: limit acepta 1 y 200 y rechaza 0 y 201; page acepta 1 y 10000 y rechaza 0", () => {
    assert.equal(parse({ limit: "1" }).limit, 1);
    assert.equal(parse({ limit: "200" }).limit, 200);
    assert.deepEqual(failure({ limit: "201" }), [{ field: "limit", message: "Must be at most 200 value." }]);
    assert.equal(failure({ limit: "0" })[0].field, "limit");
    assert.equal(failure({ page: "0" })[0].field, "page");
    assert.equal(failure({ page: "10001", limit: "1" })[0].field, "page");
    assert.equal(failure({ limit: "abc" })[0].field, "limit");
    assert.equal(failure({ limit: " 5 " })[0].field, "limit");
});

void test("R4: la ventana de offset admite exactamente 20000 filas y rechaza 20001 con detalle en page", () => {
    assert.equal(parse({ page: "101", limit: "200" }).page, 101);
    assert.deepEqual(failure({ page: "102", limit: "200" }), [
        { field: "page", message: "The page window cannot exceed 20000 rows; narrow with from and to." },
    ]);
    assert.equal(parse({ page: "501", limit: "40" }).page, 501);
    assert.equal(parse({ page: "6667", limit: "3" }).page, 6667);
    assert.equal(failure({ page: "6668", limit: "3" })[0].field, "page");
});

void test("R5: type, category, from y to validan sus valores y from debe ser anterior a to", () => {
    const query = parse({
        type: "EXPENSE",
        category: "GROCERIES",
        from: "2026-01-01T00:00:00Z",
        to: "2026-02-01T00:00:00Z",
    });
    assert.equal(query.type, "EXPENSE");
    assert.equal(query.category, "GROCERIES");
    assert.equal(query.from?.toISOString(), "2026-01-01T00:00:00.000Z");
    assert.equal(failure({ type: "NOPE" })[0].field, "type");
    assert.equal(failure({ from: "2026-01-01" })[0].field, "from");
    assert.deepEqual(failure({ from: "2026-02-01T00:00:00Z", to: "2026-01-01T00:00:00Z" }), [
        { field: "from", message: "Must be earlier than to." },
    ]);
    assert.equal(failure({ from: "2026-01-01T00:00:00Z", to: "2026-01-01T00:00:00Z" })[0].field, "from");
});

void test("R5: cualquier otro parametro o llave repetida se rechaza", () => {
    assert.deepEqual(failure({ q: "algo" }), [{ field: "q", message: "Unknown field." }]);
    assert.deepEqual(failure({ includeTotals: "true" }), [{ field: "includeTotals", message: "Unknown field." }]);
    assert.equal(failure({ sortBy: "amount" })[0].field, "sortBy");
});

void test("R1: accountIds acepta 1 a 20 ids, normaliza mayusculas y conserva el resto como llegan", () => {
    const id = randomUUID();
    assert.deepEqual(parse({ accountIds: id.toUpperCase() }).accountIds, [id]);
    assert.deepEqual(parse({ accountIds: `${id},not-a-uuid` }).accountIds, [id, "not-a-uuid"]);
    const twenty = Array.from({ length: 20 }, () => randomUUID());
    assert.deepEqual(parse({ accountIds: twenty.join(",") }).accountIds, twenty);
});

void test("R1: accountIds vacio, con elementos vacios, repetido, con mas de 20 o duplicado se rechaza", () => {
    const id = randomUUID();
    assert.equal(failure({ accountIds: "" })[0].field, "accountIds.0");
    assert.equal(failure({ accountIds: `${id},` })[0].field, "accountIds.1");
    assert.equal(failure({ accountIds: `,${id}` })[0].field, "accountIds.0");
    assert.equal(failure({ accountIds: [id, randomUUID()] })[0].field, "accountIds");
    const twentyOne = Array.from({ length: 21 }, () => randomUUID());
    assert.equal(failure({ accountIds: twentyOne.join(",") })[0].field, "accountIds");
    assert.deepEqual(failure({ accountIds: `${id},${id.toUpperCase()}` }), [
        { field: "accountIds", message: "Each account may appear only once." },
    ]);
    assert.equal(failure({ accountIds: "x".repeat(5000) })[0].field, "accountIds");
});

void test("R8: el esquema de la vista por ciclo valida cutOffDate, page y limit y rechaza campos desconocidos", () => {
    const parseCycle = (query: Record<string, unknown>) => parseSearchQuery(statementCycleQuerySchema, query);
    const defaults = parseCycle({});
    assert.equal(defaults.page, 1);
    assert.equal(defaults.limit, 50);
    assert.equal(defaults.cutOffDate, undefined);
    assert.deepEqual(parseCycle({ cutOffDate: "2026-12-15", limit: "200" }).cutOffDate, {
        year: 2026,
        month: 12,
        day: 15,
    });
    for (const query of [{ cutOffDate: "2026-02-30" }, { cutOffDate: "15/12/2026" }, { limit: "201" }, { page: "0" }]) {
        assert.throws(() => parseCycle(query), RequestValidationError, JSON.stringify(query));
    }
    assert.throws(() => parseCycle({ sortBy: "date" }), RequestValidationError);
});
