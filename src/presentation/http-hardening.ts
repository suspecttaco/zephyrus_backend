import express from "express";
import type { Express, RequestHandler } from "express";
import helmet from "helmet";

export const DEFAULT_BODY_LIMIT_BYTES = 102_400;

// frame-ancestors 'none' acompaña a X-Frame-Options: DENY para que los dos mecanismos no se contradigan.
const securityHeaders = helmet({
    frameguard: { action: "deny" },
    contentSecurityPolicy: { useDefaults: true, directives: { "frame-ancestors": ["'none'"] } },
});

export function applyHttpHardening(app: Express): void {
    app.disable("x-powered-by");
    app.use(securityHeaders);
}

export function jsonBodyParser(limitBytes: number): RequestHandler {
    return express.json({ limit: limitBytes });
}
