import { z } from "zod";
import { nameField, pageShape } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const CATEGORY_SORTABLE = ["id", "name", "createdAt"] as const;

export const categoryListQuerySchema = z.strictObject({
    ...pageShape,
    q: z.string().trim().min(1).max(100).optional(),
    ...sortFields(CATEGORY_SORTABLE, { sortBy: "createdAt", order: "asc" }),
});

export const categoryBodySchema = z.strictObject({ name: nameField });
