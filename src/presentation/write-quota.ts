import type { RequestHandler } from "express";
import type { WriteQuota } from "../application/write-quota.js";
import { WriteQuotaExceededError } from "../domain/errors.js";
import { getAuthenticatedContext } from "./authenticate.js";
import { consumesWriteQuota } from "./route-access.js";

export function createWriteQuotaGuard(quota: WriteQuota): RequestHandler {
    return async (req, _res, next) => {
        if (!consumesWriteQuota(req.method, req.originalUrl)) {
            next();
            return;
        }
        try {
            const retryAfter = await quota.consume(getAuthenticatedContext(req).ownerUserId);
            next(retryAfter > 0 ? new WriteQuotaExceededError(retryAfter, quota.limit) : undefined);
        } catch (error) {
            next(error);
        }
    };
}
