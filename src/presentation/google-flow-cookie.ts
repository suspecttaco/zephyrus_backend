import type { Request, Response } from "express";
import { GOOGLE_FLOW_TTL_SECONDS } from "../application/google-flow-state.js";

export const GOOGLE_COOKIE_NAME = "zx_google";
export const GOOGLE_COOKIE_PATH = "/api/v1/auth/google";

const VALUE_PATTERN = /^[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{43}$/;

// Un duplicado o una forma inesperada cuentan como ausente: el retorno falla cerrado.
export function readGoogleFlowCookie(req: Pick<Request, "headersDistinct">): string | undefined {
    const values = (req.headersDistinct.cookie ?? [])
        .flatMap((header) => header.split(";"))
        .flatMap((pair) => {
            const separator = pair.indexOf("=");
            if (separator === -1 || pair.slice(0, separator).trim() !== GOOGLE_COOKIE_NAME) return [];
            return [pair.slice(separator + 1).trim()];
        });
    return values.length === 1 && VALUE_PATTERN.test(values[0]) ? values[0] : undefined;
}

// Lax y no Strict: el retorno es una navegación que llega desde otro sitio.
function attributes(maxAgeSeconds: number, secure: boolean): string {
    return `HttpOnly; SameSite=Lax; Path=${GOOGLE_COOKIE_PATH}; Max-Age=${String(maxAgeSeconds)}${secure ? "; Secure" : ""}`;
}

export function setGoogleFlowCookie(res: Response, value: string, secure: boolean): void {
    res.append("Set-Cookie", `${GOOGLE_COOKIE_NAME}=${value}; ${attributes(GOOGLE_FLOW_TTL_SECONDS, secure)}`);
}

export function clearGoogleFlowCookie(res: Response, secure: boolean): void {
    res.append("Set-Cookie", `${GOOGLE_COOKIE_NAME}=; ${attributes(0, secure)}`);
}
