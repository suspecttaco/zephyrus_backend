import { createHash } from "node:crypto";
import { basename } from "node:path";

const POSTGRES_IDENTIFIER_LIMIT = 63;
const PREFIX = "backend_";
const SUFFIX = "_test";
const REFERENCE_SUFFIX = "_ref_test";
// Con este tope la base de referencia (`_ref_test` añade 4 caracteres) sigue cabiendo en 63.
const SLUG_LIMIT = POSTGRES_IDENTIFIER_LIMIT - PREFIX.length - REFERENCE_SUFFIX.length;
const HASH_LENGTH = 6;
const TEST_FILE_SUFFIX = /\.(?:test|itest|e2e|timing)\.ts$|\.ts$/;

export function slugOf(file: string): string {
    const slug = basename(file)
        .replace(TEST_FILE_SUFFIX, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    if (slug.length <= SLUG_LIMIT) return slug;
    const hash = createHash("sha256").update(slug).digest("hex").slice(0, HASH_LENGTH);
    return `${slug.slice(0, SLUG_LIMIT - HASH_LENGTH - 1)}_${hash}`;
}

export function databaseNameForFile(file: string): string {
    return `${PREFIX}${slugOf(file)}${SUFFIX}`;
}

export function databaseUrlForFile(file: string, baseUrl: string): string {
    const url = new URL(baseUrl);
    url.pathname = `/${databaseNameForFile(file)}`;
    return url.toString();
}

const PERMANENT = new Set(["backend_db_test", "backend_db_ref_test"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function referenceDatabaseName(database: string): string {
    return `${database.slice(0, -SUFFIX.length)}_ref_test`;
}

// El conjunto se deriva con la misma funcion que usa el runner; ninguna base se reconoce por patron de nombre.
export function derivedDatabases(files: readonly string[]): Set<string> {
    const names = files.map((file) => databaseNameForFile(file));
    return new Set([...names, ...names.map(referenceDatabaseName)].filter((name) => !PERMANENT.has(name)));
}

export function prunableDatabases(existing: readonly string[], files: readonly string[]): string[] {
    const derived = derivedDatabases(files);
    return existing.filter((name) => derived.has(name));
}

export function assertLocalDatabaseHost(url: string): void {
    const { hostname } = new URL(url);
    if (!LOCAL_HOSTS.has(hostname)) {
        throw new Error(`refusing to prune: the host must be localhost or 127.0.0.1, got ${hostname}`);
    }
}
