import type { Router } from "express";
import type { ComputePoolStats } from "../../application/compute-pool.js";
import {
    checkServices,
    type HealthProbes,
    type QueueSnapshot,
    type ServiceHealth,
} from "../../application/service-health.js";
import { log } from "../../application/logging/logger.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

export type HealthStatus = "ok" | "degraded";

export interface HealthReport {
    status: HealthStatus;
    timestamp: string;
    services: ServiceHealth;
    queue: QueueSnapshot | null;
    compute: ComputePoolStats | null;
}

export function buildHealthReport(
    now: Date,
    services: ServiceHealth,
    queue: QueueSnapshot | null = null,
    compute: ComputePoolStats | null = null,
): HealthReport {
    const status: HealthStatus = services.database === "down" ? "degraded" : "ok";
    return { status, timestamp: now.toISOString(), services, queue, compute };
}

// Una sola linea por cambio de estado de la base: un monitor que sondea cada segundo no debe inundar el log.
function databaseTransitionLogger(): (state: ServiceHealth["database"]) => void {
    let previous: ServiceHealth["database"] | undefined;
    return (state) => {
        const before = previous;
        previous = state;
        if (state === "down" && before !== "down") log.warn("health_database_down");
        else if (state === "up" && before === "down") log.info("health_database_recovered");
    };
}

export function addHealthRoutes(router: Router, probes: HealthProbes = {}): void {
    const observeDatabase = databaseTransitionLogger();
    router
        .route("/api/v1/health")
        .get(noStore, async (_req, res) => {
            const { services, queue, compute } = await checkServices(probes);
            observeDatabase(services.database);
            res.status(200).json(buildHealthReport(new Date(), services, queue, compute));
        })
        .all(methodNotAllowed("GET", "HEAD"));
}
