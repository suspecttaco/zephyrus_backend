import { readBoolean, readInteger } from "../persistence-config.js";

export interface CacheConfig {
    enabled: boolean;
    ttlCatalogMs: number;
    ttlListMs: number;
    memoryTtlMs: number;
    lruMaxEntries: number;
    maxEntryBytes: number;
    debugHeader: boolean;
}

export const CACHE_LIMITS = {
    ttlCatalogSeconds: { min: 1, max: 86_400, default: 300 },
    ttlListSeconds: { min: 1, max: 3600, default: 60 },
    memoryTtlSeconds: { min: 1, max: 3600, default: 30 },
    lruMaxEntries: { min: 10, max: 100_000, default: 500 },
    maxEntryBytes: { min: 1024, max: 4_194_304, default: 262_144 },
} as const;

export function loadCacheConfig(env: NodeJS.ProcessEnv): CacheConfig {
    const { ttlCatalogSeconds, ttlListSeconds, memoryTtlSeconds, lruMaxEntries, maxEntryBytes } = CACHE_LIMITS;
    return {
        enabled: readBoolean(env, "CACHE_ENABLED", true),
        ttlCatalogMs:
            readInteger(
                env,
                "CACHE_TTL_CATALOG_SECONDS",
                ttlCatalogSeconds.default,
                ttlCatalogSeconds.min,
                ttlCatalogSeconds.max,
            ) * 1000,
        ttlListMs:
            readInteger(env, "CACHE_TTL_LIST_SECONDS", ttlListSeconds.default, ttlListSeconds.min, ttlListSeconds.max) *
            1000,
        memoryTtlMs:
            readInteger(
                env,
                "CACHE_MEMORY_TTL_SECONDS",
                memoryTtlSeconds.default,
                memoryTtlSeconds.min,
                memoryTtlSeconds.max,
            ) * 1000,
        lruMaxEntries: readInteger(
            env,
            "CACHE_LRU_MAX_ENTRIES",
            lruMaxEntries.default,
            lruMaxEntries.min,
            lruMaxEntries.max,
        ),
        maxEntryBytes: readInteger(
            env,
            "CACHE_MAX_ENTRY_BYTES",
            maxEntryBytes.default,
            maxEntryBytes.min,
            maxEntryBytes.max,
        ),
        debugHeader: readBoolean(env, "CACHE_DEBUG_HEADER", false),
    };
}
