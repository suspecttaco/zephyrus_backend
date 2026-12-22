import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseSearchQuery } from "../src/presentation/request-validation.js";
import {
    MAX_INSTALLMENTS,
    advanceInstallmentsSchema,
    createInstallmentPurchaseSchema,
    installmentPurchaseListQuerySchema,
} from "../src/presentation/schemas/installment-purchase-schemas.js";

const ACCOUNT = "3f0c1e66-1a5b-4a39-9a43-0c7d2f5e8b11";

const valid = (overrides: Record<string, unknown> = {}) => ({
    accountId: ACCOUNT,
    description: "Laptop",
    totalAmountInCents: 6_000,
    totalInstallments: 6,
    monthlyPaymentInCents: 1_000,
    ...overrides,
});

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia rechazar la entrada");
}

void test("R2: un alta valida normaliza el UUID y recorta la descripcion", () => {
    const parsed = parseBody(
        createInstallmentPurchaseSchema,
        valid({ accountId: ACCOUNT.toUpperCase(), description: "  Laptop  " }),
    );
    assert.equal(parsed.accountId, ACCOUNT);
    assert.equal(parsed.description, "Laptop");
});

void test("R2: {} reporta los cinco campos y cada tipo de error nombra su campo", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(createInstallmentPurchaseSchema, {})),
        ["accountId", "description", "monthlyPaymentInCents", "totalAmountInCents", "totalInstallments"],
    );
    const cases: [Record<string, unknown>, string][] = [
        [{ accountId: "no-uuid" }, "accountId"],
        [{ description: "  " }, "description"],
        [{ description: "x".repeat(1001) }, "description"],
        [{ totalAmountInCents: 0 }, "totalAmountInCents"],
        [{ totalAmountInCents: -5 }, "totalAmountInCents"],
        [{ totalAmountInCents: 10.5 }, "totalAmountInCents"],
        [{ totalAmountInCents: "6000" }, "totalAmountInCents"],
        [{ totalInstallments: 0 }, "totalInstallments"],
        [{ totalInstallments: MAX_INSTALLMENTS + 1 }, "totalInstallments"],
        [{ totalInstallments: 2.5 }, "totalInstallments"],
        [{ monthlyPaymentInCents: 0 }, "monthlyPaymentInCents"],
        [{ monthlyPaymentInCents: "1000" }, "monthlyPaymentInCents"],
        [{ extra: true }, "extra"],
    ];
    for (const [overrides, field] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createInstallmentPurchaseSchema, valid(overrides))),
            [field],
            JSON.stringify(overrides),
        );
    }
});

void test("R2: la mensualidad debe ser el cociente redondeado hacia arriba, sin flotantes", () => {
    const accepted: [number, number, number][] = [
        [10_000, 3, 3_334],
        [10_000, 4, 2_500],
        [1, 120, 1],
        [120, 120, 1],
        [121, 120, 2],
        [Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER],
    ];
    for (const [total, installments, monthly] of accepted) {
        const parsed = parseBody(
            createInstallmentPurchaseSchema,
            valid({ totalAmountInCents: total, totalInstallments: installments, monthlyPaymentInCents: monthly }),
        );
        assert.equal(parsed.monthlyPaymentInCents, monthly);
    }
    const rejected: [number, number, number][] = [
        [10_000, 3, 3_333],
        [10_000, 3, 3_335],
        [10_000, 4, 2_499],
        [121, 120, 1],
        [121, 120, 3],
    ];
    for (const [total, installments, monthly] of rejected) {
        assert.deepEqual(
            fieldsOf(() =>
                parseBody(
                    createInstallmentPurchaseSchema,
                    valid({
                        totalAmountInCents: total,
                        totalInstallments: installments,
                        monthlyPaymentInCents: monthly,
                    }),
                ),
            ),
            ["monthlyPaymentInCents"],
            `${String(total)}/${String(installments)} -> ${String(monthly)}`,
        );
    }
});

void test("R6: count acepta 1..120 y rechaza 0, decimal, cadena, negativo, 121, ausente y campos extra", () => {
    assert.deepEqual(parseBody(advanceInstallmentsSchema, { count: 1 }), { count: 1 });
    assert.deepEqual(parseBody(advanceInstallmentsSchema, { count: 120 }), { count: 120 });
    for (const body of [{ count: 0 }, { count: 1.5 }, { count: "2" }, { count: -1 }, { count: 121 }, { count: null }]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(advanceInstallmentsSchema, body)),
            ["count"],
            JSON.stringify(body),
        );
    }
    assert.deepEqual(
        fieldsOf(() => parseBody(advanceInstallmentsSchema, { count: 1, extra: 1 })),
        ["extra"],
    );
});

void test("R2/R14: amountInCents acepta enteros >= 1 y rechaza 0, decimal, cadena, negativo y fuera de rango", () => {
    assert.deepEqual(parseBody(advanceInstallmentsSchema, { amountInCents: 1 }), { amountInCents: 1 });
    assert.deepEqual(parseBody(advanceInstallmentsSchema, { amountInCents: 2_600 }), { amountInCents: 2_600 });
    for (const body of [
        { amountInCents: 0 },
        { amountInCents: 10.5 },
        { amountInCents: "100" },
        { amountInCents: -1 },
        { amountInCents: Number.MAX_SAFE_INTEGER + 1 },
        { amountInCents: null },
    ]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(advanceInstallmentsSchema, body)),
            ["amountInCents"],
            JSON.stringify(body),
        );
    }
});

void test("R2: cuerpo vacio, ambas claves o claves extra se rechazan nombrando los campos", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(advanceInstallmentsSchema, {})),
        ["amountInCents", "count"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(advanceInstallmentsSchema, { count: 2, amountInCents: 100 })),
        ["amountInCents", "count"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(advanceInstallmentsSchema, { amountInCents: 100, extra: 1 })),
        ["extra"],
    );
});

void test("R2, R8: la consulta valida cuenta, aplica los valores por defecto y rechaza activa invalida o claves desconocidas", () => {
    const parsed = parseSearchQuery(installmentPurchaseListQuerySchema, { cuenta: ACCOUNT });
    assert.equal(parsed.cuenta, ACCOUNT);
    assert.equal(parsed.sortBy, "createdAt");
    assert.equal(parsed.order, "desc");
    assert.equal(parsed.activa, undefined);
    assert.equal(
        parseSearchQuery(installmentPurchaseListQuerySchema, { cuenta: ACCOUNT, activa: "false" }).activa,
        false,
    );
    assert.equal(
        parseSearchQuery(installmentPurchaseListQuerySchema, { cuenta: ACCOUNT, activa: "true" }).activa,
        true,
    );
    for (const query of [
        { cuenta: "no-uuid" },
        { cuenta: "" },
        { cuenta: ACCOUNT, activa: "si" },
        { cuenta: ACCOUNT, activa: "TRUE" },
        { cuenta: ACCOUNT, sortBy: "description" },
        { cuenta: ACCOUNT, otro: "1" },
        { cuenta: ACCOUNT, limit: "0" },
    ]) {
        assert.throws(() => parseSearchQuery(installmentPurchaseListQuerySchema, query), RequestValidationError);
    }
});

void test("N83 R1, R2, R4, R9: cuenta es opcional, nextChargeDate es un sortBy valido y los limites no cambian", () => {
    const global = parseSearchQuery(installmentPurchaseListQuerySchema, {});
    assert.equal(global.cuenta, undefined);
    assert.equal(global.page, 1);
    assert.equal(global.limit, 20);
    assert.equal(global.sortBy, "createdAt");
    assert.equal(global.order, "desc");
    const byNextCharge = parseSearchQuery(installmentPurchaseListQuerySchema, {
        sortBy: "nextChargeDate",
        order: "asc",
        limit: "100",
        page: "10000",
    });
    assert.equal(byNextCharge.sortBy, "nextChargeDate");
    assert.equal(byNextCharge.order, "asc");
    assert.equal(byNextCharge.limit, 100);
    for (const query of [
        { limit: "101" },
        { page: "0" },
        { page: "10001" },
        { sortBy: "accountName" },
        { cuenta: ACCOUNT, estado: "ACTIVE" },
    ]) {
        assert.throws(() => parseSearchQuery(installmentPurchaseListQuerySchema, query), RequestValidationError);
    }
});
