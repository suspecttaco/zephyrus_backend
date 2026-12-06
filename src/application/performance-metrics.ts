import type { PoolStats } from "./persistence-metrics.js";

export interface OriginCountersSnapshot {
    hits: number;
    misses: number;
}

export interface CacheMetricsSnapshot {
    enabled: boolean;
    mode: "redis" | "memory";
    health: "up" | "degraded" | "disabled";
    hits: number;
    misses: number;
    bypass: number;
    errors: number;
    evictions: number;
    redis: OriginCountersSnapshot;
    memory: OriginCountersSnapshot;
}

export interface MetricsSnapshot {
    cache: CacheMetricsSnapshot;
    pool: PoolStats | null;
}

export type MetricsProbe = () => MetricsSnapshot;

export interface MetricsAccess {
    token: string;
    read: MetricsProbe;
}

// bypass y errors no son lecturas resueltas por la cache: quedan fuera del denominador.
export function hitRatio(counters: OriginCountersSnapshot): number | null {
    const total = counters.hits + counters.misses;
    return total === 0 ? null : Math.round((counters.hits / total) * 10_000) / 10_000;
}
