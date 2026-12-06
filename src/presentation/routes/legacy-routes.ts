import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import { buildMovementsSeed } from "../../data/movements-seed.js";
import { createCsvTransform, CSV_HEADER } from "../../streams/csv-transform.js";

export function createLegacyRouter(): Router {
    const router = Router();

    router.get("/api/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    router.get("/api/movements/export", async (_req, res, next) => {
        try {
            res.status(200);
            res.setHeader("content-type", "text/csv");
            res.setHeader("content-disposition", "attachment; filename=movements.csv");
            res.write(CSV_HEADER);

            const movements = buildMovementsSeed(500);
            const source = Readable.from(movements, { objectMode: true });
            const csv = createCsvTransform();
            await pipeline(source, csv, res);
        } catch (error) {
            next(error);
        }
    });

    return router;
}
