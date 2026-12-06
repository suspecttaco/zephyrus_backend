import { z } from "zod";
import { ShoppingListStatus } from "../../domain/enums.js";
import { amountField, pageShape, uuidField } from "./entity-fields.js";
import { pendingField, sortFields } from "./search-fields.js";

export const SHOPPING_LIST_SORTABLE = ["id", "name", "createdAt"] as const;
export const SHOPPING_LIST_ITEM_SORTABLE = ["id", "name", "createdAt", "purchasedAt"] as const;

export const SHOPPING_NAME_MAX = 120;
export const ITEM_QUANTITY_MAX = 9999;

export const createShoppingListSchema = z.strictObject({
    groupId: uuidField,
    name: z.string().trim().min(1).max(SHOPPING_NAME_MAX),
});

export const createShoppingListItemSchema = z.strictObject({
    name: z.string().trim().min(1).max(SHOPPING_NAME_MAX),
    quantity: z.int().min(1).max(ITEM_QUANTITY_MAX).optional(),
    estimatedPriceInCents: amountField.nullable().optional(),
});

export const purchaseShoppingListItemSchema = z.strictObject({
    priceInCents: amountField,
});

export const shoppingListQuerySchema = z.strictObject({
    ...pageShape,
    grupo: uuidField,
    estado: z.enum(ShoppingListStatus).optional(),
    ...sortFields(SHOPPING_LIST_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});

// pendingField parsea "true" | "false"; aquí significa «comprado».
export const shoppingListItemQuerySchema = z.strictObject({
    ...pageShape,
    comprado: pendingField.optional(),
    ...sortFields(SHOPPING_LIST_ITEM_SORTABLE, { sortBy: "createdAt", order: "asc" }),
});
