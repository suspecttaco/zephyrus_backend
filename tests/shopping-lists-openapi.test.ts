import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { SHOPPING_LISTS, withShoppingListWorld } from "./support/shopping-list-http.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

const shoppingOperations = OPENAPI_OPERATIONS.filter((operation) => operation.tag === "Listas de compras");
const key = (operation: { method: string; path: string }): string =>
    `${operation.method.toUpperCase()} ${operation.path}`;

void test("R16: el documento declara exactamente las seis operaciones de /listas-compras, sin alias", () => {
    assert.deepEqual(shoppingOperations.map(key).sort(), [
        "GET /listas-compras",
        "GET /listas-compras/{id}",
        "GET /listas-compras/{id}/items",
        "POST /listas-compras",
        "POST /listas-compras/{id}/items",
        "POST /listas-compras/{id}/items/{itemId}/comprar",
    ]);
    assert.ok(doc.tags.some((tag) => tag.name === "Listas de compras"));
    assert.ok(Object.keys(doc.paths).every((path) => !path.startsWith("/shopping-lists")));
    for (const operation of shoppingOperations) {
        assert.equal(operation.public, false, key(operation));
        assert.deepEqual(doc.paths[operation.path][operation.method].security, [{ bearerAuth: [] }]);
    }
});

void test("R16: en listas, los codigos documentados de cada operacion son los observables", () => {
    const codes = (method: string, path: string): string[] =>
        Object.keys(doc.paths[path][method].responses as Json)
            .filter((code) => code !== "default")
            .sort();
    assert.deepEqual(codes("get", "/listas-compras"), ["200", "400", "401", "403", "404", "405"]);
    assert.deepEqual(codes("get", "/listas-compras/{id}"), ["200", "400", "401", "403", "404", "405"]);
    assert.deepEqual(codes("get", "/listas-compras/{id}/items"), ["200", "400", "401", "403", "404", "405"]);
    assert.deepEqual(codes("post", "/listas-compras"), ["201", "400", "401", "403", "405", "413", "415", "422"]);
    assert.deepEqual(codes("post", "/listas-compras/{id}/items"), [
        "201",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
    ]);
    assert.deepEqual(codes("post", "/listas-compras/{id}/items/{itemId}/comprar"), [
        "200",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
    ]);
});

void test("R16: los esquemas existen, los de entrada rechazan propiedades extra y el item declara su estado derivado", () => {
    const { schemas } = doc.components;
    for (const name of [
        "ShoppingList",
        "ShoppingListPage",
        "CreateShoppingListRequest",
        "ShoppingListItem",
        "ShoppingListItemPage",
        "CreateShoppingListItemRequest",
        "PurchaseShoppingListItemRequest",
    ]) {
        assert.ok(schemas[name], name);
    }
    for (const name of [
        "CreateShoppingListRequest",
        "CreateShoppingListItemRequest",
        "PurchaseShoppingListItemRequest",
    ]) {
        assert.equal(schemas[name].additionalProperties, false, name);
    }
    assert.deepEqual((schemas.CreateShoppingListRequest.required as string[]).sort(), ["groupId", "name"]);
    assert.deepEqual(schemas.CreateShoppingListItemRequest.required, ["name"]);
    assert.deepEqual(schemas.PurchaseShoppingListItemRequest.required, ["priceInCents"]);
    assert.deepEqual(Object.keys(schemas.ShoppingList.properties as Json).sort(), [
        "createdAt",
        "createdBy",
        "groupId",
        "id",
        "itemCount",
        "name",
        "purchasedCount",
        "spentInCents",
        "status",
        "updatedAt",
    ]);
    const item = schemas.ShoppingListItem.properties as Record<string, Json>;
    assert.deepEqual(Object.keys(item).sort(), [
        "addedBy",
        "createdAt",
        "estimatedPriceInCents",
        "groupId",
        "id",
        "listId",
        "name",
        "purchasedAt",
        "purchasedBy",
        "purchasedPriceInCents",
        "quantity",
        "status",
        "updatedAt",
    ]);
    assert.deepEqual(item.status.enum, ["PENDING", "PURCHASED"]);
});

void test("R16: las respuestas reales de cada ruta, incluida la compra, cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withShoppingListWorld(async (world, app) => {
            const id = String((await world.shoppingList()).id);
            const item = String((await world.item(id, { name: "Leche", quantity: 2, estimatedPriceInCents: 900 })).id);
            await world.item(id, { name: "Pan" });
            await world.list(world.ana);
            await world.get(world.beto, id);
            await world.items(world.beto, id);
            await world.purchase(world.beto, id, item, { priceInCents: 1800 });
            await world.items(world.beto, id, "comprado=true");
            await app.call("POST", SHOPPING_LISTS, world.ajeno, {});
        });
    } finally {
        recorder.stop();
    }
    const ok = new Set<string>();
    for (const response of recorder.responses) {
        const result = validator.validate(response);
        if (result.status.startsWith("2")) ok.add(result.key);
    }
    assert.deepEqual(
        [...ok].filter((entry) => entry.includes("/listas-compras")).sort(),
        shoppingOperations.map(key).sort(),
    );
});
