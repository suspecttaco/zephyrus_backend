import { createHash } from "node:crypto";

export type CacheEntity = "expense" | "settlement" | "category" | "report" | "view";

export const CACHE_PREFIX = "cache:";
export const KEY_VERSION = "v1";

function normalize(value: unknown): unknown {
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new TypeError("invalid date in cache query");
        return value.toISOString();
    }
    if (Array.isArray(value)) return value.map(normalize);
    switch (typeof value) {
        case "string":
        case "boolean":
            return value;
        case "number":
            if (!Number.isFinite(value)) throw new TypeError("non-finite number in cache query");
            return value;
        case "object": {
            if (value === null) return null;
            const entries = Object.entries(value)
                .filter(([, entry]) => entry !== undefined)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([name, entry]) => [name, normalize(entry)] as const);
            return Object.fromEntries(entries);
        }
        default:
            throw new TypeError("unsupported value in cache query");
    }
}

export function canonicalize(query: object): string {
    return JSON.stringify(normalize(query));
}

// groupId ya forma parte del alcance de la clave; repetirlo en el digest no aporta nada.
export function queryDigest(query: object): string {
    const { groupId: _groupId, ...rest } = query as Record<string, unknown>;
    return createHash("sha256").update(canonicalize(rest)).digest("hex").slice(0, 32);
}

export function buildKey(entity: CacheEntity, scope: string, token: string, digest: string): string {
    return `${CACHE_PREFIX}${KEY_VERSION}:${entity}:${scope}:${token}:${digest}`;
}

export function cacheKey(entity: CacheEntity, scope: string, token: string, query: object): string {
    return buildKey(entity, scope, token, queryDigest(query));
}

export function versionKey(scope: string): string {
    return `${CACHE_PREFIX}ver:${scope}`;
}

export const EPOCH_KEY = `${CACHE_PREFIX}epoch`;
