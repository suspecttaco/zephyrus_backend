import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseSearchQuery } from "../src/presentation/request-validation.js";
import {
    createLoanPaymentSchema,
    createLoanSchema,
    liquidateLoanSchema,
    loanListQuerySchema,
    loanPaymentListQuerySchema,
} from "../src/presentation/schemas/loan-schemas.js";

const valid = () => ({
    groupId: randomUUID(),
    lenderId: randomUUID(),
    borrowerId: randomUUID(),
    amountInCents: 1500,
    description: "renta",
});

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia fallar");
}

void test("R3: el cuerpo valido de alta se acepta, recorta la descripcion y pasa los UUID a minusculas", () => {
    const body = valid();
    const parsed = parseBody(createLoanSchema, {
        ...body,
        lenderId: body.lenderId.toUpperCase(),
        description: "  renta  ",
    });
    assert.equal(parsed.lenderId, body.lenderId);
    assert.equal(parsed.description, "renta");
});

void test("R3: {} nombra los cinco campos obligatorios", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(createLoanSchema, {})),
        ["amountInCents", "borrowerId", "description", "groupId", "lenderId"],
    );
});

void test("R3: cada tipo de error de monto, UUID, descripcion y campo extra nombra el campo", () => {
    const cases: [Record<string, unknown>, string][] = [
        [{ amountInCents: 0 }, "amountInCents"],
        [{ amountInCents: -5 }, "amountInCents"],
        [{ amountInCents: 10.5 }, "amountInCents"],
        [{ amountInCents: "100" }, "amountInCents"],
        [{ amountInCents: Number.MAX_SAFE_INTEGER + 1 }, "amountInCents"],
        [{ lenderId: "no-uuid" }, "lenderId"],
        [{ borrowerId: 7 }, "borrowerId"],
        [{ groupId: null }, "groupId"],
        [{ description: "" }, "description"],
        [{ description: "   " }, "description"],
        [{ description: "x".repeat(1001) }, "description"],
        [{ extra: true }, "extra"],
    ];
    for (const [change, field] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createLoanSchema, { ...valid(), ...change })),
            [field],
            JSON.stringify(change),
        );
    }
    assert.ok(parseBody(createLoanSchema, { ...valid(), amountInCents: Number.MAX_SAFE_INTEGER }));
    assert.ok(parseBody(createLoanSchema, { ...valid(), description: "x".repeat(1000) }));
});

void test("R3: el esquema de alta acepta prestamista y prestatario iguales (es un 422 posterior)", () => {
    const id = randomUUID();
    assert.ok(parseBody(createLoanSchema, { ...valid(), lenderId: id, borrowerId: id }));
});

void test("R3, R22: liquidar acepta {} y rechaza cualquier campo; abonar exige un monto valido sin extras", () => {
    assert.deepEqual(parseBody(liquidateLoanSchema, {}), {});
    assert.deepEqual(
        fieldsOf(() => parseBody(liquidateLoanSchema, { amountInCents: 1 })),
        ["amountInCents"],
    );
    assert.deepEqual(parseBody(createLoanPaymentSchema, { amountInCents: 3 }), { amountInCents: 3 });
    for (const body of [
        {},
        { amountInCents: 0 },
        { amountInCents: -1 },
        { amountInCents: 1.5 },
        { amountInCents: "1" },
    ]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createLoanPaymentSchema, body)),
            ["amountInCents"],
            JSON.stringify(body),
        );
    }
    assert.deepEqual(
        fieldsOf(() => parseBody(createLoanPaymentSchema, { amountInCents: 1, notes: "x" })),
        ["notes"],
    );
});

void test("R3, R10: la consulta de prestamos exige grupo, aplica valores por defecto y rechaza lo desconocido", () => {
    const grupo = randomUUID();
    const parsed = parseSearchQuery(loanListQuerySchema, { grupo });
    assert.equal(parsed.page, 1);
    assert.equal(parsed.sortBy, "createdAt");
    assert.equal(parsed.order, "desc");
    assert.equal(parseSearchQuery(loanListQuerySchema, { grupo, estado: "PAID", order: "ASC" }).order, "asc");
    assert.deepEqual(
        fieldsOf(() => parseSearchQuery(loanListQuerySchema, {})),
        ["grupo"],
    );
    for (const query of [
        { grupo, estado: "OPEN" },
        { grupo, sortBy: "description" },
        { grupo, lenderId: "x" },
        { grupo, otro: "1" },
        { grupo, page: "0" },
        { grupo, limit: "100000" },
    ]) {
        assert.throws(
            () => parseSearchQuery(loanListQuerySchema, query),
            RequestValidationError,
            JSON.stringify(query),
        );
    }
});

void test("R26: la consulta de abonos admite page, limit, sortBy y order y rechaza lo demas", () => {
    const parsed = parseSearchQuery(loanPaymentListQuerySchema, { sortBy: "amountInCents", order: "asc" });
    assert.equal(parsed.sortBy, "amountInCents");
    assert.equal(parseSearchQuery(loanPaymentListQuerySchema, {}).order, "desc");
    for (const query of [{ sortBy: "status" }, { grupo: randomUUID() }, { estado: "PAID" }]) {
        assert.throws(() => parseSearchQuery(loanPaymentListQuerySchema, query), RequestValidationError);
    }
});
