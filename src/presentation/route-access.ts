import { Router } from "express";
import type { RequestHandler } from "express";

export const API_V1_PREFIX = "/api/v1";

export function createPublicRouter(): Router {
    return Router();
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Nadie debe quedarse sin poder cerrar sesión o borrar su cuenta, y las vistas previas y marcar leídas no crean datos.
const WRITE_QUOTA_EXEMPT: readonly (readonly [method: string | null, path: RegExp])[] = [
    [null, /^\/api\/v1\/auth\//],
    ["DELETE", /^\/api\/v1\/usuarios\/[^/]+$/],
    ["POST", /^\/api\/v1\/compras-plazos\/simular$/],
    ["POST", /^\/api\/v1\/invitaciones\/consultar$/],
    ["POST", /^\/api\/v1\/compras-plazos\/[^/]+\/fecha-asiento\/simular$/],
    ["POST", /^\/api\/v1\/compras-plazos\/[^/]+\/simular$/],
    ["PATCH", /^\/api\/v1\/notificaciones\/leidas$/],
    ["PATCH", /^\/api\/v1\/notificaciones\/[^/]+\/leida$/],
    ["PUT", /^\/api\/v1\/novedades\/vista$/],
];

// Express ignora mayúsculas y la barra final al enrutar: aquí se comparan igual.
export function consumesWriteQuota(method: string, url: string): boolean {
    if (!WRITE_METHODS.has(method)) return false;
    const path = url.split("?", 1)[0].toLowerCase().replace(/\/+$/, "");
    return !WRITE_QUOTA_EXEMPT.some(([exempt, pattern]) => (exempt ?? method) === method && pattern.test(path));
}

export function createProtectedRouter(...guards: RequestHandler[]): Router {
    const router = Router();
    router.use(API_V1_PREFIX, ...guards);
    return router;
}
