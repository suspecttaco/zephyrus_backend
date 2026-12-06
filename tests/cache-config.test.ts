import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCacheConfig } from "../src/infrastructure/cache/cache-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

void test("R10: los defectos coinciden con el spec", () => {
    assert.deepEqual(loadCacheConfig({}), {
        enabled: true,
        ttlCatalogMs: 300_000,
        ttlListMs: 60_000,
        memoryTtlMs: 30_000,
        lruMaxEntries: 500,
        maxEntryBytes: 262_144,
        debugHeader: false,
    });
});

void test("R10: una variable vacía vale el defecto y los valores válidos se leen", () => {
    assert.equal(loadCacheConfig({ CACHE_TTL_LIST_SECONDS: "" }).ttlListMs, 60_000);
    const config = loadCacheConfig({
        CACHE_ENABLED: "false",
        CACHE_TTL_CATALOG_SECONDS: "10",
        CACHE_TTL_LIST_SECONDS: "5",
        CACHE_MEMORY_TTL_SECONDS: "2",
        CACHE_LRU_MAX_ENTRIES: "10",
        CACHE_MAX_ENTRY_BYTES: "1024",
        CACHE_DEBUG_HEADER: "true",
    });
    assert.deepEqual(config, {
        enabled: false,
        ttlCatalogMs: 10_000,
        ttlListMs: 5000,
        memoryTtlMs: 2000,
        lruMaxEntries: 10,
        maxEntryBytes: 1024,
        debugHeader: true,
    });
});

void test("R10: los límites de cada variable se aplican en ambos extremos", () => {
    const limits: [string, string, string][] = [
        ["CACHE_TTL_CATALOG_SECONDS", "0", "86401"],
        ["CACHE_TTL_LIST_SECONDS", "0", "3601"],
        ["CACHE_MEMORY_TTL_SECONDS", "0", "3601"],
        ["CACHE_LRU_MAX_ENTRIES", "9", "100001"],
        ["CACHE_MAX_ENTRY_BYTES", "1023", "4194305"],
    ];
    for (const [name, low, high] of limits) {
        for (const value of [low, high, "abc", "-1", "1.5"]) {
            assert.throws(() => loadCacheConfig({ [name]: value }), ConfigError, `${name}=${value}`);
        }
    }
});

void test("R10: ConfigError nombra la variable y no repite el valor", () => {
    const cases: [string, string][] = [
        ["CACHE_ENABLED", "yes"],
        ["CACHE_DEBUG_HEADER", "TRUE"],
        ["CACHE_LRU_MAX_ENTRIES", "SECRETSENTINEL"],
    ];
    for (const [name, value] of cases) {
        assert.throws(
            () => loadCacheConfig({ [name]: value }),
            (error: unknown) =>
                error instanceof ConfigError && error.message.startsWith(name) && !error.message.includes(value),
        );
    }
});
