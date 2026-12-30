import { z } from "zod";
import { MovementType } from "../../domain/enums.js";
import { normalizeId } from "../../domain/identifiers.js";
import { dateField, personalCategoryField } from "./entity-fields.js";
import { MOVEMENT_SORTABLE } from "./movement-schemas.js";
import { queryInteger } from "./query-schemas.js";
import { booleanQueryField, searchTextField, sortFields } from "./search-fields.js";

export const GLOBAL_MOVEMENTS_DEFAULT_LIMIT = 50;
export const GLOBAL_MOVEMENTS_MAX_LIMIT = 200;
export const GLOBAL_MOVEMENTS_MAX_OFFSET = 20000;
export const GLOBAL_MOVEMENTS_MAX_PAGE = 10000;
export const MAX_ACCOUNT_IDS = 20;
const MAX_ID_LENGTH = 128;

// No valida el formato: un id mal formado es una cuenta inexistente (404 uniforme), no un 400 que lo distinga.
const accountIdItem = z.string().min(1).max(MAX_ID_LENGTH).transform(normalizeId);

const accountIdsField = z
    .string()
    .max(MAX_ACCOUNT_IDS * (MAX_ID_LENGTH + 1))
    .transform((value) => value.split(","))
    .pipe(z.array(accountIdItem).min(1).max(MAX_ACCOUNT_IDS));

export const globalMovementListQuerySchema = z
    .strictObject({
        page: queryInteger({ min: 1, max: GLOBAL_MOVEMENTS_MAX_PAGE }).default(1),
        limit: queryInteger({ min: 1, max: GLOBAL_MOVEMENTS_MAX_LIMIT }).default(GLOBAL_MOVEMENTS_DEFAULT_LIMIT),
        type: z.enum(MovementType).optional(),
        category: personalCategoryField.optional(),
        from: dateField.optional(),
        to: dateField.optional(),
        accountIds: accountIdsField.optional(),
        q: searchTextField.optional(),
        includeTotals: booleanQueryField.default(false),
        ...sortFields(MOVEMENT_SORTABLE, { sortBy: "date", order: "desc" }),
    })
    .superRefine((query, ctx) => {
        if (query.from !== undefined && query.to !== undefined && query.from >= query.to) {
            ctx.addIssue({ code: "custom", path: ["from"], params: { reason: "range_order" } });
        }
        if ((query.page - 1) * query.limit > GLOBAL_MOVEMENTS_MAX_OFFSET) {
            ctx.addIssue({ code: "custom", path: ["page"], params: { reason: "offset_window" } });
        }
        if (query.accountIds !== undefined && new Set(query.accountIds).size !== query.accountIds.length) {
            ctx.addIssue({ code: "custom", path: ["accountIds"], params: { reason: "account_ids_distinct" } });
        }
    });
