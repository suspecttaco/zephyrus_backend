import type { NextFunction, Request, Response } from "express";
import { parseSearchQuery } from "./request-validation.js";
import { emptyQuerySchema } from "./schemas/query-schemas.js";

export function rejectUnknownQuery(req: Request, _res: Response, next: NextFunction): void {
    try {
        parseSearchQuery(emptyQuerySchema, req.query);
    } catch (error) {
        next(error);
        return;
    }
    next();
}
