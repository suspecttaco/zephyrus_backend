import { Router } from "express";
import type { RequestHandler } from "express";

export const API_V1_PREFIX = "/api/v1";

export function createPublicRouter(): Router {
    return Router();
}

export function createProtectedRouter(authenticate: RequestHandler): Router {
    const router = Router();
    router.use(API_V1_PREFIX, authenticate);
    return router;
}
