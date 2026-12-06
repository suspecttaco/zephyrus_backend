import { createRequire } from "node:module";
import { join } from "node:path";
import type { NextFunction, Request, Response, Router } from "express";
import { NotFoundError } from "../../domain/errors.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import type { OpenApiDocument } from "../openapi/openapi.js";

const require = createRequire(import.meta.url);
const { getAbsoluteFSPath } = require("swagger-ui-dist") as { getAbsoluteFSPath: () => string };
const ASSETS_DIR = getAbsoluteFSPath();

const DOCS_HTML = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Documentación de la API</title>
<link rel="stylesheet" href="/api/docs/assets/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="/api/docs/assets/swagger-ui-bundle.js"></script>
<script src="/api/docs/assets/init.js"></script>
</body>
</html>
`;

const INIT_JS = `window.addEventListener("load", function () {
    window.ui = SwaggerUIBundle({ url: "/api/docs-json", dom_id: "#swagger-ui" });
});
`;

type Asset = { type: string; file: string } | { type: string; content: string };

const ASSETS = new Map<string, Asset>([
    ["swagger-ui.css", { type: "text/css", file: join(ASSETS_DIR, "swagger-ui.css") }],
    ["swagger-ui-bundle.js", { type: "text/javascript", file: join(ASSETS_DIR, "swagger-ui-bundle.js") }],
    ["init.js", { type: "text/javascript", content: INIT_JS }],
]);

export function addDocsRoutes(router: Router, options: { document: OpenApiDocument }): void {
    const serialized = JSON.stringify(options.document);

    router
        .route("/api/docs")
        .get(noStore, (_req, res) => {
            res.type("html").send(DOCS_HTML);
        })
        .all(methodNotAllowed("GET", "HEAD"));

    router
        .route("/api/docs-json")
        .get(noStore, (_req, res) => {
            res.type("application/json").send(serialized);
        })
        .all(methodNotAllowed("GET", "HEAD"));

    router
        .route("/api/docs/assets/:file")
        .get((req: Request, res: Response, next: NextFunction) => {
            const file = req.params.file;
            const entry = typeof file === "string" ? ASSETS.get(file) : undefined;
            if (!entry) {
                next(new NotFoundError("asset not found"));
                return;
            }
            res.type(entry.type).set("Cache-Control", "public, max-age=3600");
            if ("content" in entry) {
                res.send(entry.content);
                return;
            }
            res.sendFile(entry.file, { dotfiles: "deny" }, (error) => {
                if (error) next(error);
            });
        })
        .all(methodNotAllowed("GET", "HEAD"));
}
