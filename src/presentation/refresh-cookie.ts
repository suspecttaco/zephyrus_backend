import type { Request, Response } from "express";
import { REFRESH_TOKEN_PATTERN } from "../domain/refresh-token.js";

export const REFRESH_COOKIE_NAME = "zx_refresh";
export const REFRESH_COOKIE_PATH = "/api/v1/auth";

export type RefreshCookie = { kind: "absent" } | { kind: "invalid" } | { kind: "valid"; token: string };

// Analizador propio y estricto en vez de cookie-parser: solo importa una cookie y un duplicado debe fallar cerrado.
export function readRefreshCookie(req: Pick<Request, "headersDistinct">): RefreshCookie {
    const headers = req.headersDistinct.cookie ?? [];
    const values: string[] = [];
    for (const header of headers) {
        for (const pair of header.split(";")) {
            const separator = pair.indexOf("=");
            if (separator === -1) continue;
            if (pair.slice(0, separator).trim() === REFRESH_COOKIE_NAME) values.push(pair.slice(separator + 1).trim());
        }
    }
    if (values.length === 0) return { kind: "absent" };
    if (values.length > 1 || !REFRESH_TOKEN_PATTERN.test(values[0])) return { kind: "invalid" };
    return { kind: "valid", token: values[0] };
}

function attributes(maxAgeSeconds: number, secure: boolean): string {
    return `HttpOnly; SameSite=Strict; Path=${REFRESH_COOKIE_PATH}; Max-Age=${String(maxAgeSeconds)}${secure ? "; Secure" : ""}`;
}

export function setRefreshCookie(res: Response, token: string, maxAgeSeconds: number, secure: boolean): void {
    res.append("Set-Cookie", `${REFRESH_COOKIE_NAME}=${token}; ${attributes(maxAgeSeconds, secure)}`);
}

export function clearRefreshCookie(res: Response, secure: boolean): void {
    res.append("Set-Cookie", `${REFRESH_COOKIE_NAME}=; ${attributes(0, secure)}`);
}
