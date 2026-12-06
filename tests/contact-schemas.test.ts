import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseSearchQuery } from "../src/presentation/request-validation.js";
import {
    contactListQuerySchema,
    contactStateSchema,
    createContactSchema,
    updateContactSchema,
} from "../src/presentation/schemas/contact-schemas.js";

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia fallar");
}

void test("R1: el alta recorta el nombre y admite correo omitido, nulo o valido", () => {
    assert.deepEqual(parseBody(createContactSchema, { name: "  Ana  " }), { name: "Ana" });
    assert.deepEqual(parseBody(createContactSchema, { name: "Ana", email: null }), { name: "Ana", email: null });
    assert.deepEqual(parseBody(createContactSchema, { name: "Ana", email: " ana@example.com " }), {
        name: "Ana",
        email: "ana@example.com",
    });
});

void test("R1: nombre vacio, de 101 caracteres, ausente o no texto nombra el campo name", () => {
    for (const body of [{}, { name: "" }, { name: "  " }, { name: "x".repeat(101) }, { name: 3 }]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createContactSchema, body)),
            ["name"],
            JSON.stringify(body),
        );
    }
    assert.equal(parseBody(createContactSchema, { name: "x".repeat(100) }).name.length, 100);
});

void test("R1: correo invalido, demasiado largo o no texto nombra el campo email", () => {
    for (const email of ["nope", "a@b", `${"a".repeat(250)}@x.co`, 5, ""]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createContactSchema, { name: "Ana", email })),
            ["email"],
            String(email),
        );
    }
});

void test("R1: un campo extra se rechaza por nombre", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(createContactSchema, { name: "Ana", hasAccount: true })),
        ["hasAccount"],
    );
});

void test("R5: la edicion exige al menos un campo y distingue null de ausente", () => {
    assert.deepEqual(parseBody(updateContactSchema, { email: null }), { email: null });
    assert.deepEqual(parseBody(updateContactSchema, { name: " Ana " }), { name: "Ana" });
    assert.deepEqual(
        fieldsOf(() => parseBody(updateContactSchema, {})),
        ["body"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(updateContactSchema, { name: "" })),
        ["name"],
    );
});

void test("R14: archivar y restaurar solo aceptan un objeto vacio", () => {
    assert.deepEqual(parseBody(contactStateSchema, {}), {});
    assert.deepEqual(
        fieldsOf(() => parseBody(contactStateSchema, { reason: "x" })),
        ["reason"],
    );
});

void test("R4: la consulta usa ACTIVE, orden por nombre ascendente y pagina 1 de 20 por defecto", () => {
    assert.deepEqual(parseSearchQuery(contactListQuerySchema, {}), {
        page: 1,
        limit: 20,
        estado: "ACTIVE",
        sortBy: "name",
        order: "asc",
    });
    const parsed = parseSearchQuery(contactListQuerySchema, {
        estado: "ARCHIVED",
        buscar: "  ana ",
        sortBy: "createdAt",
        order: "DESC",
        page: "2",
        limit: "5",
    });
    assert.deepEqual(parsed, {
        page: 2,
        limit: 5,
        estado: "ARCHIVED",
        buscar: "ana",
        sortBy: "createdAt",
        order: "desc",
    });
});

void test("R4: estado, orden, buscar, paginacion o claves desconocidas invalidos nombran su campo", () => {
    const cases: [Record<string, string>, string][] = [
        [{ estado: "ALL" }, "estado"],
        [{ sortBy: "email" }, "sortBy"],
        [{ order: "up" }, "order"],
        [{ buscar: "" }, "buscar"],
        [{ buscar: "x".repeat(101) }, "buscar"],
        [{ page: "0" }, "page"],
        [{ limit: "101" }, "limit"],
        [{ foo: "1" }, "foo"],
    ];
    for (const [query, field] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseSearchQuery(contactListQuerySchema, query)),
            [field],
            JSON.stringify(query),
        );
    }
});
