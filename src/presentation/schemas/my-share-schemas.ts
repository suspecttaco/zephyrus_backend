import { z } from "zod";
import { MY_SHARE_DIRECTIONS, MY_SHARE_ORIGINS, MY_SHARE_SOURCE_TYPES } from "../../domain/my-share.js";
import { dateField, pageShape, uuidField } from "./entity-fields.js";

export const myShareDetailQuerySchema = z
    .strictObject({
        ...pageShape,
        origin: z.enum(MY_SHARE_ORIGINS).optional(),
        type: z.enum(MY_SHARE_SOURCE_TYPES).optional(),
        counterpartyId: uuidField.optional(),
        direction: z.enum(MY_SHARE_DIRECTIONS).optional(),
        from: dateField.optional(),
        to: dateField.optional(),
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from <= query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });
