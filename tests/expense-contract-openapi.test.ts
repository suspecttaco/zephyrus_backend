import { test } from "node:test";
import assert from "node:assert/strict";
import {
    CATEGORY_CONFLICT_REASONS,
    INSTALLMENT_EDIT_CONFLICT_REASONS,
    BULK_COLLECTION_CONFLICT_REASONS,
    RELEASE_NOTE_CONFLICT_REASONS,
    ACCOUNT_DELETION_BLOCK_REASONS,
    ACCOUNT_REJECTION_REASONS,
    EXPENSE_REJECTION_REASONS,
} from "../src/domain/errors.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

interface ObjectSchema {
    required: string[];
    properties: {
        error: { properties: { details: { items: { properties: { reason: { enum: string[] } } } } } };
    };
}

interface Operation {
    parameters: { name: string }[];
    responses: Record<string, { headers?: Record<string, unknown> } | undefined>;
}

const document = buildOpenApiDocument() as unknown as {
    components: { schemas: Record<string, ObjectSchema> };
    paths: Record<string, { post: Operation }>;
};

void test("R15: OpenAPI documenta cabecera, repetición, reason, categoryName y totalInCents", () => {
    const { schemas } = document.components;
    assert.ok(schemas.Expense.required.includes("categoryName"));
    assert.ok(schemas.ExpensePage.required.includes("totalInCents"));
    assert.deepEqual(schemas.Error.properties.error.properties.details.items.properties.reason.enum, [
        ...EXPENSE_REJECTION_REASONS,
        ...ACCOUNT_REJECTION_REASONS,
        ...ACCOUNT_DELETION_BLOCK_REASONS,
        ...CATEGORY_CONFLICT_REASONS,
        ...INSTALLMENT_EDIT_CONFLICT_REASONS,
        ...RELEASE_NOTE_CONFLICT_REASONS,
        ...BULK_COLLECTION_CONFLICT_REASONS,
        "limit_reached",
        "write_quota_exceeded",
    ]);
    for (const path of ["/gastos/repartir"]) {
        const operation = document.paths[path].post;
        assert.deepEqual(
            operation.parameters.map((parameter) => parameter.name),
            ["Idempotency-Key"],
        );
        assert.ok(operation.responses["200"]?.headers?.["Idempotent-Replayed"]);
        assert.ok(operation.responses["201"]);
    }
});
