import type { Router } from "express";
import { HttpError } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

// El Upgrade lo atiende el servidor WebSocket; una petición HTTP normal a la misma ruta recibe 426.
export function addRealtimeRoutes(router: Router): void {
    router
        .route("/api/v1/ws")
        .get((_req, res, next) => {
            res.setHeader("Upgrade", "websocket");
            res.setHeader("Connection", "Upgrade");
            next(new HttpError(426, "invalid_request"));
        })
        .all(methodNotAllowed("GET"));
}
