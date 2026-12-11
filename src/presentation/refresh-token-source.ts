import type { Request } from "express";
import { FieldValidationError } from "../domain/errors.js";
import { HttpError } from "./http.js";
import { readRefreshCookie } from "./refresh-cookie.js";
import type { RefreshTransport } from "./schemas/auth-schemas.js";

export interface RefreshTokenSource {
    token: string;
    transport: RefreshTransport;
}

// `strict` (renovación): la forma inválida y la ausencia son 400. `lenient` (cierre de sesión): lo inválido se ignora,
// porque cerrar sesión nunca debe fallar por una cookie corrupta; solo cookie y cuerpo a la vez siguen siendo 400.
export function resolveRefreshToken(
    req: Pick<Request, "headersDistinct">,
    bodyToken: string | undefined,
    mode: "strict" | "lenient",
): RefreshTokenSource | null {
    const cookie = readRefreshCookie(req);
    if (cookie.kind === "invalid" && mode === "strict") {
        throw new FieldValidationError("refreshToken", "the refresh cookie is malformed");
    }
    const fromCookie = cookie.kind === "valid" ? cookie.token : undefined;
    if (fromCookie !== undefined && bodyToken !== undefined) {
        throw new FieldValidationError("refreshToken", "send the refresh token in the body or in the cookie, not both");
    }
    if (bodyToken !== undefined) return { token: bodyToken, transport: "body" };
    if (fromCookie !== undefined) return { token: fromCookie, transport: "cookie" };
    if (mode === "strict") throw new FieldValidationError("refreshToken", "refreshToken is required");
    return null;
}

const JSON_CONTENT_TYPE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i;

// Con la cookie la petición es autenticable sin cuerpo, así que un envío cross-site sin Content-Type JSON (formulario,
// text/plain o fetch sin cuerpo) podría rotar o revocar la sesión: se exige JSON antes de leer el token.
export function requireJsonForRefresh(req: Pick<Request, "headers" | "headersDistinct">): void {
    const contentType = req.headers["content-type"];
    const isJson = contentType !== undefined && JSON_CONTENT_TYPE.test(contentType);
    if (isJson) return;
    if (contentType !== undefined || readRefreshCookie(req).kind !== "absent") {
        throw new HttpError(415, "unsupported_media_type");
    }
}
