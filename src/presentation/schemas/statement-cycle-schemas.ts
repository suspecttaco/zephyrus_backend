import { z } from "zod";
import { civilDateField } from "./entity-fields.js";
import {
    GLOBAL_MOVEMENTS_DEFAULT_LIMIT,
    GLOBAL_MOVEMENTS_MAX_LIMIT,
    GLOBAL_MOVEMENTS_MAX_PAGE,
} from "./all-movements-schemas.js";
import { queryInteger } from "./query-schemas.js";

export const statementCycleQuerySchema = z.strictObject({
    page: queryInteger({ min: 1, max: GLOBAL_MOVEMENTS_MAX_PAGE }).default(1),
    limit: queryInteger({ min: 1, max: GLOBAL_MOVEMENTS_MAX_LIMIT }).default(GLOBAL_MOVEMENTS_DEFAULT_LIMIT),
    cutOffDate: civilDateField.optional(),
});
