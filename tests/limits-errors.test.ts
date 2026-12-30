import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../src/application/resource-limits.js";
import { LIMITED_RESOURCES, ResourceLimitError, WriteQuotaExceededError } from "../src/domain/errors.js";
import { errorToResponse } from "../src/presentation/http.js";

void test("N99 R1: los topes por defecto son los de la tabla", () => {
    assert.deepEqual(DEFAULT_RESOURCE_LIMITS, {
        accounts: 30,
        households: 10,
        installment_purchases: 100,
        household_members: 20,
        household_invitations: 10,
        budgets: 100,
        household_categories: 15,
        household_categories_total: 100,
        shopping_lists: 100,
        shopping_list_items: 200,
        loans: 100,
        investments: 50,
        contacts_active: 200,
        contacts_total: 1000,
        recurring_payments: 100,
        personal_debts: 500,
        household_debts: 200,
        household_debts_per_creditor: 100,
        personal_debt_collections: 200,
        household_debt_collections: 100,
        personal_categories: 15,
        personal_categories_total: 100,
    });
    assert.deepEqual(Object.keys(DEFAULT_RESOURCE_LIMITS), [...LIMITED_RESOURCES]);
});

void test("N99 R2: el último recurso permitido pasa y el siguiente se rechaza con recurso y tope", () => {
    assert.doesNotThrow(() => {
        assertWithinLimit("accounts", 29, DEFAULT_RESOURCE_LIMITS);
    });
    assert.throws(
        () => {
            assertWithinLimit("accounts", 30, DEFAULT_RESOURCE_LIMITS);
        },
        (error: unknown) => error instanceof ResourceLimitError && error.resource === "accounts" && error.limit === 30,
    );
});

void test("N99 R2: el tope responde 409 limit_reached con sus detalles", () => {
    const response = errorToResponse(new ResourceLimitError("loans", 100));
    assert.equal(response.status, 409);
    assert.deepEqual(response.body.error, {
        code: "limit_reached",
        message: "The limit for this resource has been reached.",
        details: [
            {
                field: "limit",
                reason: "limit_reached",
                resource: "loans",
                limit: 100,
                message: "The limit for this resource has been reached.",
            },
        ],
    });
});

void test("N99 R6: el cupo agotado responde 429 write_quota_exceeded con Retry-After", () => {
    const response = errorToResponse(new WriteQuotaExceededError(120, 500));
    assert.equal(response.status, 429);
    assert.deepEqual(response.headers, { "Retry-After": "120" });
    assert.equal(response.body.error.code, "write_quota_exceeded");
    assert.equal(response.body.error.details?.[0].limit, 500);
});
