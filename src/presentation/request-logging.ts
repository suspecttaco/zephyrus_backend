import { randomUUID } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { log } from "../application/logging/logger.js";
import type { LogLevel } from "../application/logging/logger.js";
import { REQUEST_ID_PATTERN, runInRequestScope } from "../application/logging/request-scope.js";
import { peekAuthenticatedContext } from "./authenticate.js";

export const REQUEST_ID_HEADER = "X-Request-Id";

const ROUTE_TEMPLATE = /^\/[A-Za-z0-9_:./-]{0,190}$/;

export function routeTemplateOf(req: Request): string | null {
    const path = (req.route as { path?: unknown } | undefined)?.path;
    const template = typeof path === "string" ? `${req.baseUrl}${path}` : "";
    return ROUTE_TEMPLATE.test(template) ? template : null;
}

// Un id con otro formato se descarta sin eco: aceptarlo permitiría falsificar líneas o colar datos en los logs.
function incomingRequestId(req: Request): string | undefined {
    const values = req.headersDistinct["x-request-id"];
    if (values?.length !== 1) return undefined;
    return REQUEST_ID_PATTERN.test(values[0]) ? values[0] : undefined;
}

export function requestIdOf(res: Response): string | undefined {
    const id: unknown = res.locals.requestId;
    return typeof id === "string" ? id : undefined;
}

function levelOf(status: number): LogLevel {
    if (status >= 500) return "error";
    return status >= 400 ? "warn" : "info";
}

// La query string no se registra: puede llevar correos o identificadores que no deben quedar en los logs.
export function logRequest(req: Request, res: Response, startMs: number): void {
    const id = requestIdOf(res);
    const logger = id ? log.withRequestId(id) : log;
    const errorCode: unknown = res.locals.errorCode;
    logger[levelOf(res.statusCode)]("http_request", {
        method: req.method,
        path: req.originalUrl.split("?")[0],
        status: res.statusCode,
        durationMs: Date.now() - startMs,
        userId: peekAuthenticatedContext(req)?.ownerUserId,
        route: routeTemplateOf(req) ?? undefined,
        errorCode: typeof errorCode === "string" ? errorCode : undefined,
    });
}

export function requestContext(options: { logging: boolean }): RequestHandler {
    return (req, res, next) => {
        const requestId = incomingRequestId(req) ?? randomUUID();
        res.setHeader(REQUEST_ID_HEADER, requestId);
        res.locals.requestId = requestId;
        if (options.logging) {
            const startMs = Date.now();
            res.on("finish", () => {
                logRequest(req, res, startMs);
            });
        }
        runInRequestScope({ requestId }, next);
    };
}

// El analizador de cuerpo ejecuta sus callbacks con el contexto del socket; se reabre el ámbito para lo que sigue.
export function rebindRequestScope(): RequestHandler {
    return (_req, res, next) => {
        const requestId = requestIdOf(res);
        if (requestId === undefined) {
            next();
            return;
        }
        runInRequestScope({ requestId }, next);
    };
}
