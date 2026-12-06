import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseQuery, parseSearchQuery } from "../src/presentation/request-validation.js";
import { categoryListQuerySchema } from "../src/presentation/schemas/category-schemas.js";
import { expenseListQuerySchema } from "../src/presentation/schemas/expense-schemas.js";
import { groupListQuerySchema } from "../src/presentation/schemas/group-schemas.js";
import { participationListQuerySchema } from "../src/presentation/schemas/participation-schemas.js";
import { monthField, orderField, pendingField, sortFields } from "../src/presentation/schemas/search-fields.js";
import { settlementListQuerySchema } from "../src/presentation/schemas/settlement-schemas.js";
import { userListQuerySchema } from "../src/presentation/schemas/user-schemas.js";

const id = randomUUID();

function failure(parse: typeof parseSearchQuery, schema: ZodType, input: unknown): RequestValidationError {
    try {
        parse(schema, input);
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return error;
    }
    throw new assert.AssertionError({ message: `se esperaba un error para ${JSON.stringify(input)}` });
}

void test("parseSearchQuery marca el error de consulta para responder 400 con un detalle por parámetro", () => {
    const error = failure(parseSearchQuery, expenseListQuerySchema, { grupo: id, limit: "0", sortBy: "fecha" });
    assert.equal(error.source, "query");
    assert.equal(error.asBadRequest, true);
    assert.deepEqual(error.details, [
        { field: "limit", message: "Must be at least 1 value." },
        { field: "sortBy", message: "Invalid value." },
    ]);
});

void test("parseQuery conserva el error sin marca para que el resto de rutas responda 422", () => {
    const error = failure(parseQuery, expenseListQuerySchema, { grupo: id, limit: "0" });
    assert.equal(error.asBadRequest, false);
});

void test("los detalles no repiten el valor enviado, truncan las claves a 64 y se limitan a 20", () => {
    const secret = "valor-secreto-123";
    const error = failure(parseSearchQuery, expenseListQuerySchema, { grupo: secret, mes: secret });
    assert.doesNotMatch(JSON.stringify(error.details), new RegExp(secret));

    const longKey = "k".repeat(200);
    const unknown = failure(parseSearchQuery, expenseListQuerySchema, { grupo: id, [longKey]: "1" });
    assert.equal(unknown.details[0].field.length, 64);

    const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`extra${String(index)}`, "1"]));
    assert.equal(failure(parseSearchQuery, expenseListQuerySchema, { grupo: id, ...many }).details.length, 20);
});

void test("la misma consulta inválida produce siempre el mismo error", () => {
    const query = { grupo: "x", page: ["1", "2"], extra: "1" };
    assert.deepEqual(
        failure(parseSearchQuery, expenseListQuerySchema, query).details,
        failure(parseSearchQuery, expenseListQuerySchema, query).details,
    );
});

void test("gastos acepta filtros combinados y aplica el orden por defecto de fecha descendente", () => {
    const parsed = parseSearchQuery(expenseListQuerySchema, { grupo: id.toUpperCase(), categoria: id, mes: "2026-04" });
    assert.deepEqual(parsed, {
        page: 1,
        limit: 20,
        grupo: id,
        categoria: id,
        mes: { year: 2026, month: 4 },
        sortBy: "date",
        order: "desc",
    });
});

void test("gastos rechaza el nombre antiguo del grupo, un grupo ausente y las reglas cruzadas", () => {
    for (const query of [
        {},
        { grupo: "1" },
        { groupId: id },
        { grupo: id, categoryId: id },
        { grupo: id, mes: "2026-04", from: "2026-04-01T00:00:00Z" },
        { grupo: id, mes: "4", to: "2026-04-01T00:00:00Z" },
        { grupo: id, from: "2026-05-01T00:00:00Z", to: "2026-05-01T00:00:00Z" },
        { grupo: id, from: "2026-05-02T00:00:00Z", to: "2026-05-01T00:00:00Z" },
        { grupo: id, sortBy: "description" },
        { grupo: id, sortBy: "fecha;DROP" },
        { grupo: id, order: "Asc" },
        { grupo: id, limit: "101" },
        { grupo: id, page: "10001" },
        { grupo: id, limit: "1e1" },
        { grupo: id, page: ["1", "2"] },
    ]) {
        assert.equal(
            failure(parseSearchQuery, expenseListQuerySchema, query).asBadRequest,
            true,
            JSON.stringify(query),
        );
    }
});

void test("liquidaciones traduce pendiente a booleano y lo declara incompatible con status", () => {
    assert.equal(parseSearchQuery(settlementListQuerySchema, { grupo: id, pendiente: "true" }).pendiente, true);
    assert.equal(parseSearchQuery(settlementListQuerySchema, { grupo: id, pendiente: "false" }).pendiente, false);
    assert.equal(parseSearchQuery(settlementListQuerySchema, { grupo: id }).pendiente, undefined);
    for (const query of [
        { grupo: id, pendiente: "true", status: "NOTIFIED" },
        { grupo: id, pendiente: "1" },
        { grupo: id, pendiente: "TRUE" },
        { grupo: id, pendiente: "" },
        { grupo: id, status: "PAGADA" },
        { grupo: id, sortBy: "notes" },
        {},
    ]) {
        assert.equal(
            failure(parseSearchQuery, settlementListQuerySchema, query).asBadRequest,
            true,
            JSON.stringify(query),
        );
    }
});

void test("participaciones exige expenseId y acepta solo su lista blanca de orden", () => {
    assert.equal(
        parseSearchQuery(participationListQuerySchema, { expenseId: id, sortBy: "amountInCents", order: "DESC" }).order,
        "desc",
    );
    for (const query of [{}, { expenseId: "1" }, { expenseId: id, userId: id }, { expenseId: id, sortBy: "userId" }]) {
        assert.equal(failure(parseSearchQuery, participationListQuerySchema, query).asBadRequest, true);
    }
});

void test("hogares, categorías y usuarios aceptan su orden y rechazan valores fuera de la lista", () => {
    assert.deepEqual(parseSearchQuery(groupListQuerySchema, { sortBy: "updatedAt", order: "ASC" }), {
        page: 1,
        limit: 20,
        sortBy: "updatedAt",
        order: "asc",
    });
    assert.equal(parseSearchQuery(categoryListQuerySchema, { sortBy: "name" }).sortBy, "name");
    assert.equal(parseSearchQuery(userListQuerySchema, { order: "ASC" }).order, "asc");
    assert.equal(parseSearchQuery(userListQuerySchema, {}).sortBy, "createdAt");
    assert.equal(parseSearchQuery(userListQuerySchema, {}).order, "desc");
    for (const [schema, query] of [
        [groupListQuerySchema, { sortBy: "description" }],
        [categoryListQuerySchema, { sortBy: "updatedAt" }],
        [userListQuerySchema, { sortBy: "passwordHash" }],
        [userListQuerySchema, { order: "up" }],
    ] as const) {
        assert.equal(failure(parseSearchQuery, schema, query).asBadRequest, true, JSON.stringify(query));
    }
});

void test("mes acepta AAAA-MM y 1 a 12 con o sin cero inicial", () => {
    assert.deepEqual(monthField.parse("2026-04"), { year: 2026, month: 4 });
    assert.deepEqual(monthField.parse("1970-01"), { year: 1970, month: 1 });
    assert.deepEqual(monthField.parse("2999-12"), { year: 2999, month: 12 });
    assert.deepEqual(monthField.parse("4"), { month: 4 });
    assert.deepEqual(monthField.parse("04"), { month: 4 });
    assert.deepEqual(monthField.parse("12"), { month: 12 });
});

void test("mes rechaza cualquier otro formato o año fuera de rango", () => {
    for (const value of [
        "0",
        "00",
        "13",
        "2026-13",
        "2026-00",
        "2026-1",
        "abril",
        "",
        " 4",
        "4 ",
        "+4",
        "1969-12",
        "3000-01",
        "2026-04-01",
        "1e1",
        "-1",
    ]) {
        assert.equal(monthField.safeParse(value).success, false, JSON.stringify(value));
    }
    assert.equal(monthField.safeParse(4).success, false);
    assert.equal(monthField.safeParse(["4", "5"]).success, false);
});

void test("order acepta solo ASC, DESC, asc y desc y se normaliza a minúsculas", () => {
    assert.deepEqual(
        ["ASC", "asc", "DESC", "desc"].map((value) => orderField.parse(value)),
        ["asc", "asc", "desc", "desc"],
    );
    for (const value of ["Asc", "aSC", "up", "", "ASC ", 1]) assert.equal(orderField.safeParse(value).success, false);
});

void test("pendiente acepta solo las cadenas true y false en minúscula", () => {
    assert.equal(pendingField.parse("true"), true);
    assert.equal(pendingField.parse("false"), false);
    for (const value of ["TRUE", "False", "1", "0", "yes", "", true]) {
        assert.equal(pendingField.safeParse(value).success, false, String(value));
    }
});

void test("sortFields aplica el valor por defecto de cada recurso y rechaza lo que no está en su lista", () => {
    const fields = sortFields(["a", "b"] as const, { sortBy: "b", order: "desc" });
    assert.equal(fields.sortBy.parse(undefined), "b");
    assert.equal(fields.order.parse(undefined), "desc");
    assert.equal(fields.sortBy.parse("a"), "a");
    assert.equal(fields.sortBy.safeParse("c").success, false);
});
