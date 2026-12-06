import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler, Router } from "express";
import { hitRatio, type MetricsAccess, type MetricsSnapshot } from "../../application/performance-metrics.js";
import type { PoolStats } from "../../application/persistence-metrics.js";
import { UnauthenticatedError } from "../../domain/errors.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

export const METRICS_PATH = "/api/v1/metricas/rendimiento";

interface OriginReport {
    hits: number;
    misses: number;
    hitRatio: number | null;
}

export interface PerformanceMetrics {
    timestamp: string;
    cache: {
        enabled: boolean;
        mode: "redis" | "memory";
        health: "up" | "degraded" | "disabled";
        hits: number;
        misses: number;
        bypass: number;
        errors: number;
        evictions: number;
        hitRatio: number | null;
        redis: OriginReport;
        memory: OriginReport;
    };
    pool: ({ driver: "postgres" } & PoolStats) | null;
}

function origin({ hits, misses }: { hits: number; misses: number }): OriginReport {
    return { hits, misses, hitRatio: hitRatio({ hits, misses }) };
}

// Lista blanca: solo contadores numericos y estados; nunca claves de cache, URLs ni datos de usuario.
export function buildPerformanceMetrics(now: Date, snapshot: MetricsSnapshot): PerformanceMetrics {
    const { cache, pool } = snapshot;
    return {
        timestamp: now.toISOString(),
        cache: {
            enabled: cache.enabled,
            mode: cache.mode,
            health: cache.health,
            hits: cache.hits,
            misses: cache.misses,
            bypass: cache.bypass,
            errors: cache.errors,
            evictions: cache.evictions,
            hitRatio: hitRatio(cache),
            redis: origin(cache.redis),
            memory: origin(cache.memory),
        },
        pool: pool
            ? {
                  driver: "postgres",
                  max: pool.max,
                  total: pool.total,
                  idle: pool.idle,
                  waiting: pool.waiting,
                  errors: pool.errors,
              }
            : null,
    };
}

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

export function requireMetricsToken(token: string): RequestHandler {
    const expected = digest(token);
    return (req, _res, next) => {
        const header = req.header("authorization") ?? "";
        const match = /^Bearer (.+)$/.exec(header);
        if (match && timingSafeEqual(digest(match[1]), expected)) {
            next();
            return;
        }
        next(new UnauthenticatedError("metrics token required"));
    };
}

export function addMetricsRoutes(router: Router, access: MetricsAccess, now: () => Date = () => new Date()): void {
    router
        .route(METRICS_PATH)
        .get(noStore, requireMetricsToken(access.token), (_req, res) => {
            res.status(200).json(buildPerformanceMetrics(now(), access.read()));
        })
        .all(methodNotAllowed("GET", "HEAD"));
}
