import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseSearchQuery } from "../src/presentation/request-validation.js";
import { createExpenseSchema, updateExpenseSchema } from "../src/presentation/schemas/expense-schemas.js";
import { createHouseholdDebtSchema } from "../src/presentation/schemas/household-debt-schemas.js";
import { myShareDetailQuerySchema } from "../src/presentation/schemas/my-share-schemas.js";
import { parseBody } from "../src/presentation/request-validation.js";

const UUID = "11111111-1111-4111-8111-111111111111";

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia fallar");
}

const parse = (query: Record<string, unknown>) => parseSearchQuery(myShareDetailQuerySchema, query);

void test("R14, R17: without parameters the detail uses the /libreta defaults", () => {
    const query = parse({});
    assert.deepEqual([query.page, query.limit], [1, 20]);
    assert.equal(query.origin, undefined);
});

void test("R14: every filter is accepted, combinable, and the UUID is normalized to lowercase", () => {
    const query = parse({
        page: "2",
        limit: "5",
        origin: "SHOPPING_LIST",
        type: "household_debt_collection",
        counterpartyId: UUID.toUpperCase(),
        direction: "i_owe",
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-31T23:59:59.000Z",
    });
    assert.deepEqual(
        [query.page, query.limit, query.origin, query.type, query.counterpartyId, query.direction],
        [2, 5, "SHOPPING_LIST", "household_debt_collection", UUID, "i_owe"],
    );
    assert.equal(query.from?.toISOString(), "2026-12-01T00:00:00.000Z");
});

void test("R14: from equal to to is accepted", () => {
    const instant = "2026-12-01T00:00:00.000Z";
    assert.equal(
        parse({ from: instant, to: instant }).from?.getTime(),
        parse({ from: instant, to: instant }).to?.getTime(),
    );
});

void test("R14: each invalid value names its field", () => {
    assert.deepEqual(
        fieldsOf(() => parse({ origin: "FOOD" })),
        ["origin"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ origin: "expense" })),
        ["origin"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ type: "loan_payments" })),
        ["type"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ direction: "mine" })),
        ["direction"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ counterpartyId: "no-uuid" })),
        ["counterpartyId"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ from: "2026-12-01" })),
        ["from"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ to: "ayer" })),
        ["to"],
    );
});

void test("R14: from after to and unknown parameters are rejected", () => {
    assert.deepEqual(
        fieldsOf(() => parse({ from: "2026-12-02T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" })),
        ["from"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ userId: UUID })),
        ["userId"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ grupo: UUID })),
        ["grupo"],
    );
});

void test("R17: page and limit use the same bounds as /libreta", () => {
    assert.deepEqual(
        fieldsOf(() => parse({ page: "0" })),
        ["page"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ limit: "0" })),
        ["limit"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ limit: "100000" })),
        ["limit"],
    );
    assert.deepEqual(
        fieldsOf(() => parse({ page: "uno" })),
        ["page"],
    );
});

const expenseBody = {
    groupId: UUID,
    categoryId: UUID,
    description: "Super",
    amountInCents: 900,
    split: [{ userId: UUID, amountInCents: 900 }],
};

void test("R8: POST /gastos accepts an optional shoppingListId UUID and rejects other types", () => {
    assert.equal(parseBody(createExpenseSchema, expenseBody).shoppingListId, undefined);
    assert.equal(
        parseBody(createExpenseSchema, { ...expenseBody, shoppingListId: UUID.toUpperCase() }).shoppingListId,
        UUID,
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(createExpenseSchema, { ...expenseBody, shoppingListId: null })),
        ["shoppingListId"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(createExpenseSchema, { ...expenseBody, shoppingListId: "x" })),
        ["shoppingListId"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(createExpenseSchema, { ...expenseBody, shoppingListId: 5 })),
        ["shoppingListId"],
    );
});

void test("R8: PATCH /gastos accepts shoppingListId as UUID or null and a body with only that field", () => {
    assert.equal(parseBody(updateExpenseSchema, { shoppingListId: UUID }).shoppingListId, UUID);
    assert.equal(parseBody(updateExpenseSchema, { shoppingListId: null }).shoppingListId, null);
    assert.deepEqual(
        fieldsOf(() => parseBody(updateExpenseSchema, { shoppingListId: "x" })),
        ["shoppingListId"],
    );
});

void test("R9: the NEW_EXPENSE source of a household debt accepts shoppingListId; the EXPENSE source does not", () => {
    const base = { groupId: UUID, debtorId: UUID, concept: "c", amountInCents: 300 };
    const source = { type: "NEW_EXPENSE", categoryId: UUID, description: "d", spentInCents: 900 };
    assert.equal(
        parseBody(createHouseholdDebtSchema, { ...base, source: { ...source, shoppingListId: UUID } }).source.type,
        "NEW_EXPENSE",
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(createHouseholdDebtSchema, { ...base, source: { ...source, shoppingListId: "x" } })),
        ["source.shoppingListId"],
    );
    assert.ok(
        fieldsOf(() =>
            parseBody(createHouseholdDebtSchema, {
                ...base,
                source: { type: "EXPENSE", expenseId: UUID, shoppingListId: UUID },
            }),
        ).length > 0,
    );
});
