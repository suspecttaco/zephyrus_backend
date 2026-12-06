import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseSearchQuery } from "../src/presentation/request-validation.js";
import {
    createShoppingListItemSchema,
    createShoppingListSchema,
    purchaseShoppingListItemSchema,
    shoppingListItemQuerySchema,
    shoppingListQuerySchema,
} from "../src/presentation/schemas/shopping-list-schemas.js";

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia fallar");
}

const valid = () => ({ groupId: randomUUID(), name: "Super" });

void test("R3: el cuerpo valido de alta recorta el nombre y pasa el UUID a minusculas", () => {
    const body = valid();
    assert.deepEqual(
        parseBody(createShoppingListSchema, { groupId: body.groupId.toUpperCase(), name: "  Super  " }),
        body,
    );
});

void test("R3: {} nombra groupId y name y cada tipo de error nombra su campo", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(createShoppingListSchema, {})),
        ["groupId", "name"],
    );
    const cases: [Record<string, unknown>, string][] = [
        [{ groupId: "x" }, "groupId"],
        [{ groupId: null }, "groupId"],
        [{ name: "" }, "name"],
        [{ name: "   " }, "name"],
        [{ name: 7 }, "name"],
        [{ name: "x".repeat(121) }, "name"],
        [{ extra: true }, "extra"],
    ];
    for (const [change, field] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createShoppingListSchema, { ...valid(), ...change })),
            [field],
            JSON.stringify(change),
        );
    }
    assert.equal(parseBody(createShoppingListSchema, { ...valid(), name: "x".repeat(120) }).name.length, 120);
});

void test("R5: el item valido admite cantidad y precio estimado nulos u omitidos", () => {
    assert.deepEqual(parseBody(createShoppingListItemSchema, { name: " Leche " }), { name: "Leche" });
    assert.deepEqual(
        parseBody(createShoppingListItemSchema, { name: "Pan", quantity: 9999, estimatedPriceInCents: null }),
        { name: "Pan", quantity: 9999, estimatedPriceInCents: null },
    );
    assert.equal(
        parseBody(createShoppingListItemSchema, { name: "a", estimatedPriceInCents: Number.MAX_SAFE_INTEGER })
            .estimatedPriceInCents,
        Number.MAX_SAFE_INTEGER,
    );
});

void test("R6: cada tipo de error del item nombra su campo", () => {
    assert.deepEqual(
        fieldsOf(() => parseBody(createShoppingListItemSchema, {})),
        ["name"],
    );
    const cases: [Record<string, unknown>, string][] = [
        [{ name: "" }, "name"],
        [{ name: "x".repeat(121) }, "name"],
        [{ name: 5 }, "name"],
        [{ quantity: 0 }, "quantity"],
        [{ quantity: -1 }, "quantity"],
        [{ quantity: 1.5 }, "quantity"],
        [{ quantity: 10000 }, "quantity"],
        [{ quantity: "2" }, "quantity"],
        [{ estimatedPriceInCents: 0 }, "estimatedPriceInCents"],
        [{ estimatedPriceInCents: -5 }, "estimatedPriceInCents"],
        [{ estimatedPriceInCents: 1.5 }, "estimatedPriceInCents"],
        [{ estimatedPriceInCents: "10" }, "estimatedPriceInCents"],
        [{ estimatedPriceInCents: Number.MAX_SAFE_INTEGER + 1 }, "estimatedPriceInCents"],
        [{ extra: 1 }, "extra"],
    ];
    for (const [change, field] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createShoppingListItemSchema, { name: "Leche", ...change })),
            [field],
            JSON.stringify(change),
        );
    }
});

void test("R9: la compra exige priceInCents entero positivo y rechaza campos extra", () => {
    assert.deepEqual(parseBody(purchaseShoppingListItemSchema, { priceInCents: 1 }), { priceInCents: 1 });
    assert.deepEqual(
        fieldsOf(() => parseBody(purchaseShoppingListItemSchema, {})),
        ["priceInCents"],
    );
    for (const price of [0, -1, 1.5, "10", null, Number.MAX_SAFE_INTEGER + 1]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(purchaseShoppingListItemSchema, { priceInCents: price })),
            ["priceInCents"],
            String(price),
        );
    }
    assert.deepEqual(
        fieldsOf(() => parseBody(purchaseShoppingListItemSchema, { priceInCents: 1, extra: 1 })),
        ["extra"],
    );
});

void test("R11: la consulta de listas exige grupo, aplica valores por defecto y rechaza desconocidos", () => {
    const grupo = randomUUID();
    const parsed = parseSearchQuery(shoppingListQuerySchema, { grupo });
    assert.deepEqual([parsed.grupo, parsed.sortBy, parsed.order, parsed.page], [grupo, "createdAt", "desc", 1]);
    assert.equal(parseSearchQuery(shoppingListQuerySchema, { grupo, estado: "CANCELLED" }).estado, "CANCELLED");
    assert.deepEqual(
        fieldsOf(() => parseSearchQuery(shoppingListQuerySchema, {})),
        ["grupo"],
    );
    for (const query of [{ estado: "ACTIVE" }, { sortBy: "status" }, { order: "up" }, { otro: "1" }, { page: "0" }]) {
        assert.ok(fieldsOf(() => parseSearchQuery(shoppingListQuerySchema, { grupo, ...query })).length > 0);
    }
});

void test("R11: la consulta de items interpreta comprado, ordena por purchasedAt y rechaza desconocidos", () => {
    const parsed = parseSearchQuery(shoppingListItemQuerySchema, {});
    assert.deepEqual([parsed.sortBy, parsed.order, parsed.comprado], ["createdAt", "asc", undefined]);
    assert.equal(parseSearchQuery(shoppingListItemQuerySchema, { comprado: "true" }).comprado, true);
    assert.equal(parseSearchQuery(shoppingListItemQuerySchema, { comprado: "false" }).comprado, false);
    assert.equal(parseSearchQuery(shoppingListItemQuerySchema, { sortBy: "purchasedAt" }).sortBy, "purchasedAt");
    for (const query of [{ comprado: "si" }, { sortBy: "quantity" }, { grupo: randomUUID() }, { limit: "100000" }]) {
        assert.ok(fieldsOf(() => parseSearchQuery(shoppingListItemQuerySchema, query)).length > 0);
    }
});
