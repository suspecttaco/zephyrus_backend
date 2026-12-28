import { ShoppingListStatus } from "../../domain/enums.js";
import {
    createShoppingListItemSchema,
    createShoppingListSchema,
    purchaseShoppingListItemSchema,
    shoppingListItemQuerySchema,
    shoppingListQuerySchema,
} from "../schemas/shopping-list-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const CENTS = { type: "integer", minimum: 0, description: "Monto en centavos." };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

function pageOf(item: string): Json {
    return object({
        data: { type: "array", items: { $ref: `#/components/schemas/${item}` } },
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer" },
        totalPages: { type: "integer" },
    });
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: las listas cambian con cada alta o compra y no pasan por la caché de lectura.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const BASE = "/listas-compras";

export function shoppingListOperations(): DocumentedOperation[] {
    const common = { tag: "Listas de compras", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listShoppingLists",
            summary: "Listar las listas de compras de un hogar, de la más nueva a la más vieja",
            success: {
                status: 200,
                schema: "ShoppingListPage",
                description: "Página de listas con sus agregados",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(shoppingListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createShoppingList",
            summary: "Crear una lista de compras del hogar",
            description:
                "Cualquier miembro del hogar con permiso de escritura (administrador del hogar o miembro); el lector y quien no pertenece al hogar reciben 403. Un hogar citado que no existe responde 422.",
            success: { status: 201, schema: "ShoppingList", description: "Lista abierta", headers: NO_STORE },
            errors: [400, 401, 403, 405, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateShoppingListRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getShoppingList",
            summary:
                "Consultar una lista de compras con sus agregados (ajena, inexistente o mal formada dan el mismo 403)",
            success: { status: 200, schema: "ShoppingList", description: "Lista", headers: NO_STORE },
            errors: [401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/items`,
            operationId: "addShoppingListItem",
            summary: "Agregar un ítem a una lista abierta",
            description:
                "`quantity` es un entero entre 1 y 9999 (1 por omisión); `estimatedPriceInCents` es opcional. Una lista que no está abierta responde 409.",
            success: { status: 201, schema: "ShoppingListItem", description: "Ítem pendiente", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CreateShoppingListItemRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}/items`,
            operationId: "listShoppingListItems",
            summary: "Listar los ítems de una lista, del más viejo al más nuevo",
            success: {
                status: 200,
                schema: "ShoppingListItemPage",
                description: "Página de ítems",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(shoppingListItemQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/items/{itemId}/comprar`,
            operationId: "purchaseShoppingListItem",
            summary: "Marcar un ítem como comprado registrando su precio",
            description:
                "`priceInCents` es el total pagado por el ítem completo. La compra es definitiva (no se puede deshacer) y no crea gasto ni movimiento ni toca saldos. Un ítem ya comprado o una lista que no está abierta responden 409; un ítem que no existe o es de otra lista, 404.",
            success: { status: 200, schema: "ShoppingListItem", description: "Ítem comprado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id", "itemId"],
            body: { $ref: "#/components/schemas/PurchaseShoppingListItemRequest" },
        },
    ];
}

export function shoppingListSchemas(): Record<string, Json> {
    return {
        ShoppingListStatus: { type: "string", enum: Object.values(ShoppingListStatus) },
        ShoppingList: object({
            id: UUID,
            groupId: UUID,
            name: { type: "string" },
            status: { $ref: "#/components/schemas/ShoppingListStatus" },
            createdBy: UUID,
            itemCount: { type: "integer", minimum: 0, description: "Ítems de la lista." },
            purchasedCount: { type: "integer", minimum: 0, description: "Ítems ya comprados." },
            spentInCents: { ...CENTS, description: "Suma de los precios de compra." },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        ShoppingListPage: pageOf("ShoppingList"),
        CreateShoppingListRequest: toOpenApiSchema(createShoppingListSchema),
        ShoppingListItem: object({
            id: UUID,
            listId: UUID,
            groupId: UUID,
            name: { type: "string" },
            quantity: { type: "integer", minimum: 1, maximum: 9999 },
            estimatedPriceInCents: { ...CENTS, minimum: 1, nullable: true },
            status: {
                type: "string",
                enum: ["PENDING", "PURCHASED"],
                description: "Derivado: PURCHASED cuando hay comprador, precio y fecha de compra.",
            },
            addedBy: UUID,
            purchasedBy: { ...UUID, nullable: true },
            purchasedPriceInCents: {
                ...CENTS,
                minimum: 1,
                nullable: true,
                description: "Total pagado por el ítem completo.",
            },
            purchasedAt: { ...DATE_TIME, nullable: true },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        ShoppingListItemPage: pageOf("ShoppingListItem"),
        CreateShoppingListItemRequest: toOpenApiSchema(createShoppingListItemSchema),
        PurchaseShoppingListItemRequest: toOpenApiSchema(purchaseShoppingListItemSchema),
    };
}
