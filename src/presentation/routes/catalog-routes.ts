import type { Router } from "express";
import type { ListPublicCatalog } from "../../application/use-cases/categories/list-public-catalog.js";
import { asyncHandler, noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { parseSearchQuery } from "../request-validation.js";
import { categoryListQuerySchema } from "../schemas/category-schemas.js";
import { serializeCategory, serializePage } from "../serializers.js";

export interface PublicCatalogDependencies {
    listPublicCatalog: ListPublicCatalog;
}

export function addPublicCatalogRoutes(router: Router, deps: PublicCatalogDependencies): void {
    router
        .route("/api/v1/items")
        .get(
            noStore,
            asyncHandler(async (req, res) => {
                const query = parseSearchQuery(categoryListQuerySchema, req.query);
                const page = await deps.listPublicCatalog.execute(query);
                res.status(200).json(serializePage(page, query, serializeCategory));
            }),
        )
        .all(methodNotAllowed("GET", "HEAD"));
}
