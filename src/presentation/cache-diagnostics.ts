import type { NextFunction, Request, Response } from "express";
import type { CacheOutcome, RequestCacheOutcomes } from "../application/cache-outcome.js";

export function cacheDiagnostics(outcomes: RequestCacheOutcomes) {
    return (_req: Request, res: Response, next: NextFunction): void => {
        outcomes.run((current) => {
            const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
            // writeHead se invoca una sola vez por respuesta y es el último punto en que se pueden añadir cabeceras.
            res.writeHead = ((...args: unknown[]) => {
                const outcome: CacheOutcome | undefined = current();
                if (outcome !== undefined && !res.headersSent) res.setHeader("X-Cache", outcome);
                return writeHead(...args);
            }) as typeof res.writeHead;
            next();
        });
    };
}
