import type { Request } from "express";
import { RequestValidationError } from "./http.js";
import { idempotencyKeySchema } from "./schemas/personal-debt-schemas.js";

const IDEMPOTENCY_HEADER = "Idempotency-Key";

export function idempotencyKeyOf(req: Request): string | undefined {
    const raw = req.get(IDEMPOTENCY_HEADER);
    if (raw === undefined) return undefined;
    const parsed = idempotencyKeySchema.safeParse(raw);
    if (!parsed.success) {
        throw new RequestValidationError("body", [{ field: IDEMPOTENCY_HEADER, message: "The value is invalid." }]);
    }
    return parsed.data;
}
