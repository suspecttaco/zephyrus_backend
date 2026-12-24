import type { Request } from "express";
import type { RequestOrigin } from "../application/current-password-guard.js";
import { normalizeIp } from "./authenticate.js";

export function requestOrigin(req: Request): RequestOrigin {
    return { ip: (req.ip ?? "unknown").replace(/^::ffff:/, ""), ipAddress: normalizeIp(req.ip) };
}
