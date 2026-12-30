import { z } from "zod";
import { CATEGORY_NAME_MAX_LENGTH } from "../../domain/category-list.js";
import { pageShape } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const CATEGORY_SORTABLE = ["id", "name", "createdAt"] as const;

export const categoryListQuerySchema = z.strictObject({
    ...pageShape,
    q: z.string().trim().min(1).max(100).optional(),
    ...sortFields(CATEGORY_SORTABLE, { sortBy: "createdAt", order: "asc" }),
});

export const scopedCategoryBodySchema = z.strictObject({
    name: z.string().trim().min(1).max(CATEGORY_NAME_MAX_LENGTH),
});
