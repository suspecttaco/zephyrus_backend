import type { Request } from "express";
import type { z } from "zod";
import { NotFoundError } from "../domain/errors.js";
import { RequestValidationError } from "./http.js";
import { parseParams } from "./request-validation.js";

// Un parametro invalido es inalcanzable por enrutamiento; si ocurriera, se trata como recurso inexistente sin eco del valor.
export function routeParams<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
    try {
        return parseParams(schema, req.params);
    } catch (error) {
        if (error instanceof RequestValidationError) throw new NotFoundError("resource not found");
        throw error;
    }
}
