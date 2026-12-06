export { hitRatio } from "../../application/performance-metrics.js";

export interface OriginCounters {
    hits: number;
    misses: number;
}

export interface CacheStats {
    hits: number;
    misses: number;
    bypass: number;
    errors: number;
    evictions: number;
    redis: OriginCounters;
    memory: OriginCounters;
}

export type CacheCounters = Omit<CacheStats, "evictions">;

export function newCounters(): CacheCounters {
    return { hits: 0, misses: 0, bypass: 0, errors: 0, redis: { hits: 0, misses: 0 }, memory: { hits: 0, misses: 0 } };
}

// Mismo prefijo que FallbackCacheStore pone al token: con Redis caído la clave es m- y la lectura cuenta en memoria.
export function originOfKey(key: string): "redis" | "memory" {
    return key.includes(":r-") ? "redis" : "memory";
}
