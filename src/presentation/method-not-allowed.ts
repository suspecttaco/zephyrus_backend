import type { RequestHandler } from "express";
import { HttpError } from "./http.js";

export function methodNotAllowed(...allowed: string[]): RequestHandler {
    return (_req, res, next) => {
        res.setHeader("Allow", allowed.join(", "));
        next(new HttpError(405, "method_not_allowed"));
    };
}
