import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementCategory, MovementType } from "../src/domain/enums.js";
import { RequestValidationError } from "../src/presentation/http.js";
import type { ErrorDetail } from "../src/presentation/http.js";
import { parseSearchQuery } from "../src/presentation/request-validation.js";
import { movementListQuerySchema } from "../src/presentation/schemas/movement-schemas.js";

const parse = (query: unknown) => parseSearchQuery(movementListQuerySchema, query);

function details(query: unknown): ErrorDetail[] {
    try {
        parse(query);
    } catch (error) {
        if (error instanceof RequestValidationError) return error.details;
        throw error;
    }
    assert.fail("la consulta debía rechazarse");
}

void test("sin parámetros el esquema aplica página 1, límite 20 y orden date descendente", () => {
    const query = parse({});
    assert.deepEqual([query.page, query.limit, query.sortBy, query.order], [1, 20, "date", "desc"]);
    assert.deepEqual([query.type, query.category, query.from, query.to], [undefined, undefined, undefined, undefined]);
});

void test("una consulta completa se normaliza a números, enums y fechas", () => {
    const query = parse({
        page: "2",
        limit: "50",
        sortBy: "amountInCents",
        order: "ASC",
        type: "TRANSFER",
        category: "RENT",
        from: "2026-05-01T00:00:00Z",
        to: "2026-06-01T00:00:00Z",
    });
    assert.equal(query.page, 2);
    assert.equal(query.limit, 50);
    assert.equal(query.order, "asc");
    assert.equal(query.type, MovementType.TRANSFER);
    assert.equal(query.category, MovementCategory.RENT);
    assert.equal(query.from?.toISOString(), "2026-05-01T00:00:00.000Z");
    assert.equal(query.to?.toISOString(), "2026-06-01T00:00:00.000Z");
});

void test("cada violación se reporta por parámetro y sin repetir el valor recibido", () => {
    const cases: [Record<string, unknown>, string][] = [
        [{ page: "0" }, "page"],
        [{ limit: "101" }, "limit"],
        [{ limit: ["1", "2"] }, "limit"],
        [{ sortBy: "secreto-sortby" }, "sortBy"],
        [{ order: "secreto-order" }, "order"],
        [{ type: "secreto-type" }, "type"],
        [{ category: "secreto-category" }, "category"],
        [{ from: "secreto-from" }, "from"],
        [{ from: "2026-06-01T00:00:00Z", to: "2026-05-01T00:00:00Z" }, "from"],
        [{ secreto: "x" }, "secreto"],
    ];
    for (const [query, path] of cases) {
        const found = details(query);
        assert.ok(
            found.some((detail) => detail.field === path),
            JSON.stringify(query),
        );
        assert.ok(!JSON.stringify(found).includes("secreto-"), JSON.stringify(query));
    }
});
