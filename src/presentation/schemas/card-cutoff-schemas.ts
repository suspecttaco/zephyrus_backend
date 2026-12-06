import { z } from "zod";
import { queryInteger } from "./query-schemas.js";

export const MAX_CUTOFF_HORIZON_DAYS = 366;

export const cardCutoffQuerySchema = z.strictObject({
    dias: queryInteger({ min: 0, max: MAX_CUTOFF_HORIZON_DAYS }).optional(),
});
