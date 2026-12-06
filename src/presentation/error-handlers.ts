import type { ErrorRequestHandler, Request, RequestHandler } from "express";
import {
    ComputeError,
    ComputeUnavailableError,
    ForbiddenError,
    NotFoundError,
    UnauthorizedGroupActionError,
} from "../domain/errors.js";
import { isUuid } from "../domain/identifiers.js";
import type { DenialReason } from "../domain/security-audit-types.js";
import type { SecurityAuditRecorder, SecurityAttempt } from "../application/security-audit-recorder.js";
import { normalizeIp, peekAuthenticatedContext } from "./authenticate.js";
import { errorToResponse } from "./http.js";
import { requestIdOf, routeTemplateOf } from "./request-logging.js";
import { logSecurityEvent } from "./security-log.js";
import { log } from "../application/logging/logger.js";
import { redactText, serializeError } from "../application/logging/redact.js";

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
    next(new NotFoundError("route not found"));
};

// Solo la plantilla de la ruta: la URL cruda y la consulta pueden llevar datos personales.
function resourceOf(req: Request, template: string | null): string {
    const method = req.method.toUpperCase();
    return `${/^[A-Z]{3,7}$/.test(method) ? method : "UNKNOWN"} ${template ?? "/unmatched"}`;
}

// req.params no sobrevive hasta el manejador de errores (Express lo reinicia por capa): se recuperan los valores de
// los segmentos `:param` de la plantilla contra la ruta, sin consulta.
function entityIdOf(req: Request, template: string | null): string | null {
    if (template === null) return null;
    const actual = req.originalUrl.split("?")[0].split("/");
    const pattern = template.split("/");
    if (actual.length !== pattern.length) return null;
    const ids = pattern.flatMap((segment, index) =>
        segment.startsWith(":") && isUuid(actual[index]) ? [actual[index].toLowerCase()] : [],
    );
    return ids.length === 0 ? null : ids[ids.length - 1];
}

function deniedAttempt(error: ForbiddenError | UnauthorizedGroupActionError, req: Request): SecurityAttempt {
    const reason: DenialReason = error instanceof ForbiddenError ? error.reason : "not_owner_or_member";
    const template = routeTemplateOf(req);
    return {
        action: "access.denied",
        ipAddress: peekAuthenticatedContext(req)?.ipAddress ?? normalizeIp(req.ip),
        actorId: peekAuthenticatedContext(req)?.ownerUserId ?? null,
        reason,
        resource: resourceOf(req, template),
        entityId: entityIdOf(req, template),
    };
}

export interface ErrorHandlerOptions {
    securityAudit?: SecurityAuditRecorder;
}

const MAX_ERROR_MESSAGE = 200;

function describeComputeError(error: ComputeError): string {
    return error instanceof ComputeUnavailableError
        ? `${error.constructor.name} ${error.reason}`
        : error.constructor.name;
}

export function createErrorHandler(options: ErrorHandlerOptions = {}): ErrorRequestHandler {
    const recorder = options.securityAudit;
    return (error, req, res, next) => {
        if (res.headersSent) {
            next(error);
            return;
        }
        const { status, body, headers } = errorToResponse(error);
        res.locals.errorCode = body.error.code;
        if (status >= 500) {
            const id = requestIdOf(res);
            (id ? log.withRequestId(id) : log).error("http_error", {
                status,
                errorName: error instanceof Error ? error.constructor.name : "UnknownError",
                code: body.error.code,
                message: redactText(
                    error instanceof ComputeError ? describeComputeError(error) : (serializeError(error).message ?? ""),
                    MAX_ERROR_MESSAGE,
                ),
            });
        }
        if (error instanceof ForbiddenError) {
            const context = peekAuthenticatedContext(req);
            logSecurityEvent({
                event: "access_denied",
                ...(context && { userId: context.ownerUserId, role: context.role }),
                method: req.method,
                route: (req.route as { path?: string } | undefined)?.path ?? "unmatched",
            });
        }
        const respond = (): void => {
            if (status === 401) res.setHeader("WWW-Authenticate", "Bearer");
            for (const [name, value] of Object.entries(headers ?? {})) res.setHeader(name, value);
            res.status(status).json(body);
        };
        if (
            recorder &&
            status === 403 &&
            (error instanceof ForbiddenError || error instanceof UnauthorizedGroupActionError)
        ) {
            // La decisión de acceso ya está tomada; se espera la traza (acotada) para que exista al responder.
            return recorder.record(deniedAttempt(error, req)).then(respond);
        }
        respond();
    };
}

export const errorHandler: ErrorRequestHandler = createErrorHandler();
