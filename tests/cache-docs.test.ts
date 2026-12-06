/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment -- el documento OpenAPI es JSON dinámico */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

const ROOT = new URL("..", import.meta.url).pathname;
const readme = readFileSync(join(ROOT, "_old_README.md"), "utf8");
const envExample = readFileSync(join(ROOT, ".env.example"), "utf8");

const CACHE_VARIABLES = [
    "CACHE_ENABLED",
    "CACHE_TTL_CATALOG_SECONDS",
    "CACHE_TTL_LIST_SECONDS",
    "CACHE_MEMORY_TTL_SECONDS",
    "CACHE_LRU_MAX_ENTRIES",
    "CACHE_MAX_ENTRY_BYTES",
    "CACHE_DEBUG_HEADER",
];

void test("R15: cada variable de caché aparece en el README y en .env.example", () => {
    for (const name of CACHE_VARIABLES) {
        assert.ok(readme.includes(`\`${name}\``), `README ${name}`);
        assert.match(envExample, new RegExp(`^# ${name}=`, "m"), `.env.example ${name}`);
    }
});

void test("R15: el README incluye la sección «Caché de lectura» con sus puntos obligatorios", () => {
    assert.match(readme, /^### Caché de lectura$/m);
    const section = readme.slice(readme.indexOf("### Caché de lectura"));
    for (const needle of [
        "Cache-Aside",
        "Límites conocidos",
        "volatile-lru",
        "npm run redis:up",
        "X-Cache",
        "UnitOfWork",
        "TTL de memoria",
        "no se comparte",
    ]) {
        assert.ok(section.toLowerCase().includes(needle.toLowerCase()), needle);
    }
});

type Doc = any;

void test("R14: /health declara services.cache con sus tres estados", () => {
    const doc = buildOpenApiDocument() as Doc;
    const services = doc.components.schemas.Health.properties.services;
    assert.deepEqual(services.required, ["database", "redis", "cache", "queue", "compute"]);
    assert.deepEqual(services.properties.cache.enum, ["up", "degraded", "disabled"]);
});

void test("R14: X-Cache solo se documenta en el 200 de los listados y vistas cacheados", () => {
    const doc = buildOpenApiDocument() as Doc;
    const withHeader: string[] = [];
    for (const [path, item] of Object.entries<Doc>(doc.paths)) {
        for (const [method, operation] of Object.entries<Doc>(item)) {
            const header = operation.responses["200"]?.headers?.["X-Cache"];
            if (header) {
                withHeader.push(`${method} ${path}`);
                assert.deepEqual(header.schema.enum, ["HIT", "MISS", "BYPASS"]);
                assert.match(header.description, /CACHE_DEBUG_HEADER=true/);
            }
        }
    }
    assert.deepEqual(withHeader.sort(), [
        "get /categoriagastos",
        "get /categories",
        "get /expenses",
        "get /gastos",
        "get /grupos/{id}/balance",
        "get /grupos/{id}/balances",
        "get /grupos/{id}/deudas",
        "get /grupos/{id}/libreta",
        "get /liquidaciones",
        "get /liquidacionpagos",
    ]);
});

void test("R14: la caché no añade códigos de estado a los listados", () => {
    const lists = OPENAPI_OPERATIONS.filter(
        (op) =>
            ["/categoriagastos", "/gastos", "/liquidacionpagos", "/liquidaciones"].includes(op.path) &&
            op.method === "get",
    );
    assert.equal(lists.length, 4);
    for (const op of lists)
        assert.ok(
            op.errors.every((status) => status < 500),
            op.path,
        );
});
