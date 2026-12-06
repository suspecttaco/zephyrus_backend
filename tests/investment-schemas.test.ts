import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseSearchQuery } from "../src/presentation/request-validation.js";
import {
    createInvestmentContributionSchema,
    createInvestmentReturnSchema,
    createInvestmentSchema,
    investmentContributionListQuerySchema,
    investmentListQuerySchema,
    investmentReturnListQuerySchema,
} from "../src/presentation/schemas/investment-schemas.js";

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia fallar");
}

const valid = () => ({ groupId: randomUUID(), name: "Fondo" });

void test("R3: el cuerpo valido de alta recorta el nombre, pasa el UUID a minusculas y admite expectedReturn nulo u omitido", () => {
    const body = valid();
    const parsed = parseBody(createInvestmentSchema, {
        groupId: body.groupId.toUpperCase(),
        name: "  Fondo  ",
        expectedReturn: 12.34,
    });
    assert.deepEqual(parsed, { groupId: body.groupId, name: "Fondo", expectedReturn: 12.34 });
    assert.equal(parseBody(createInvestmentSchema, { ...body, expectedReturn: null }).expectedReturn, null);
    assert.equal(parseBody(createInvestmentSchema, body).expectedReturn, undefined);
});

void test("R3: {} nombra groupId y name", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(createInvestmentSchema, {})),
        ["groupId", "name"],
    );
});

void test("R3: cada tipo de error de alta nombra el campo", () => {
    const cases: [Record<string, unknown>, string][] = [
        [{ groupId: "x" }, "groupId"],
        [{ groupId: null }, "groupId"],
        [{ name: "" }, "name"],
        [{ name: "   " }, "name"],
        [{ name: 7 }, "name"],
        [{ name: "x".repeat(121) }, "name"],
        [{ expectedReturn: -0.01 }, "expectedReturn"],
        [{ expectedReturn: 1000.01 }, "expectedReturn"],
        [{ expectedReturn: 1.005 }, "expectedReturn"],
        [{ expectedReturn: "NaN" }, "expectedReturn"],
        [{ expectedReturn: "5" }, "expectedReturn"],
        [{ expectedReturn: Number.POSITIVE_INFINITY }, "expectedReturn"],
        [{ extra: true }, "extra"],
    ];
    for (const [change, field] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createInvestmentSchema, { ...valid(), ...change })),
            [field],
            JSON.stringify(change),
        );
    }
    for (const good of [0, 1000, 0.1, 1.1, 99.99]) {
        assert.equal(parseBody(createInvestmentSchema, { ...valid(), expectedReturn: good }).expectedReturn, good);
    }
    assert.ok(parseBody(createInvestmentSchema, { ...valid(), name: "x".repeat(120) }));
});

void test("R6: el aporte exige accountId UUID y monto entero positivo sin extras", () => {
    const account = randomUUID();
    assert.deepEqual(parseBody(createInvestmentContributionSchema, { accountId: account, amountInCents: 3 }), {
        accountId: account,
        amountInCents: 3,
    });
    assert.deepEqual(
        fieldsOf(() => parseBody(createInvestmentContributionSchema, {})),
        ["accountId", "amountInCents"],
    );
    for (const amountInCents of [0, -1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1, null]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createInvestmentContributionSchema, { accountId: account, amountInCents })),
            ["amountInCents"],
            String(amountInCents),
        );
    }
    assert.deepEqual(
        fieldsOf(() => parseBody(createInvestmentContributionSchema, { accountId: "x", amountInCents: 1 })),
        ["accountId"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(createInvestmentContributionSchema, { accountId: account, amountInCents: 1, a: 1 })),
        ["a"],
    );
});

void test("R9: el rendimiento admite montos con signo distintos de cero y descripcion opcional de 1 a 500", () => {
    assert.deepEqual(parseBody(createInvestmentReturnSchema, { amountInCents: -250 }), { amountInCents: -250 });
    assert.equal(parseBody(createInvestmentReturnSchema, { amountInCents: 5, description: "  x  " }).description, "x");
    assert.equal(
        parseBody(createInvestmentReturnSchema, { amountInCents: Number.MAX_SAFE_INTEGER }).amountInCents,
        Number.MAX_SAFE_INTEGER,
    );
    assert.equal(
        parseBody(createInvestmentReturnSchema, { amountInCents: -Number.MAX_SAFE_INTEGER }).amountInCents,
        -Number.MAX_SAFE_INTEGER,
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(createInvestmentReturnSchema, {})),
        ["amountInCents"],
    );
    for (const amountInCents of [0, 0.5, "5", Number.MAX_SAFE_INTEGER + 1, null]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createInvestmentReturnSchema, { amountInCents })),
            ["amountInCents"],
            String(amountInCents),
        );
    }
    for (const description of ["", "   ", "x".repeat(501), 7]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createInvestmentReturnSchema, { amountInCents: 1, description })),
            ["description"],
        );
    }
    assert.deepEqual(
        fieldsOf(() => parseBody(createInvestmentReturnSchema, { amountInCents: 1, extra: 1 })),
        ["extra"],
    );
});

void test("R3, R12: la consulta de inversiones exige grupo, aplica valores por defecto y rechaza lo desconocido", () => {
    const grupo = randomUUID();
    const parsed = parseSearchQuery(investmentListQuerySchema, { grupo });
    assert.equal(parsed.page, 1);
    assert.equal(parsed.sortBy, "createdAt");
    assert.equal(parsed.order, "desc");
    assert.equal(
        parseSearchQuery(investmentListQuerySchema, { grupo, estado: "LIQUIDATED", order: "ASC" }).order,
        "asc",
    );
    assert.deepEqual(
        fieldsOf(() => parseSearchQuery(investmentListQuerySchema, {})),
        ["grupo"],
    );
    for (const query of [
        { grupo, estado: "OPEN" },
        { grupo, sortBy: "expectedReturn" },
        { grupo, otro: "1" },
        { grupo, page: "0" },
        { grupo, limit: "100000" },
    ]) {
        assert.throws(
            () => parseSearchQuery(investmentListQuerySchema, query),
            RequestValidationError,
            JSON.stringify(query),
        );
    }
});

void test("R12: las consultas de aportes y rendimientos admiten paginacion y orden; solo los aportes filtran por userId", () => {
    const userId = randomUUID();
    const parsed = parseSearchQuery(investmentContributionListQuerySchema, {
        userId: userId.toUpperCase(),
        sortBy: "amountInCents",
        order: "asc",
    });
    assert.equal(parsed.userId, userId);
    assert.equal(parsed.sortBy, "amountInCents");
    assert.equal(parseSearchQuery(investmentReturnListQuerySchema, {}).order, "desc");
    for (const query of [{ sortBy: "status" }, { userId }, { grupo: randomUUID() }]) {
        assert.throws(() => parseSearchQuery(investmentReturnListQuerySchema, query), RequestValidationError);
    }
    assert.throws(
        () => parseSearchQuery(investmentContributionListQuerySchema, { userId: "x" }),
        RequestValidationError,
    );
});
