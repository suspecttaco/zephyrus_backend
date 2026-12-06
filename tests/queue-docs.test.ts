import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

const root = join(import.meta.dirname, "..");
const readme = readFileSync(join(root, "_old_README.md"), "utf8");
const envExample = readFileSync(join(root, ".env.example"), "utf8");
const configSource = readFileSync(join(root, "src/infrastructure/queue/queue-config.ts"), "utf8");

const variables = [...new Set([...configSource.matchAll(/"(QUEUE_[A-Z_]+)"/g)].map((match) => match[1]))];

void test("R17: la configuracion declara las trece variables QUEUE_ esperadas", () => {
    assert.equal(variables.length, 13);
});

void test("R17: el README y .env.example mencionan cada variable de loadQueueConfig", () => {
    for (const name of variables) {
        assert.ok(readme.includes(name), `README sin ${name}`);
        assert.match(envExample, new RegExp(name), `.env.example sin ${name}`);
    }
});

void test("R17: el README documenta ack/nack, reintentos, DLQ, CLI, health, despliegue horizontal, cierre y limites", () => {
    for (const mention of [
        "Cola de trabajos (BullMQ)",
        "ack()",
        "nack(",
        "min(QUEUE_BACKOFF_BASE_MS * 2^(n-1), QUEUE_BACKOFF_MAX_MS)",
        "npm run queue:dlq -- list",
        "npm run queue:dlq -- retry <id>",
        "npm run queue:dlq -- discard <id>",
        "enqueueBestEffort",
        "--scale worker=3",
        "QUEUE_SHUTDOWN_TIMEOUT_MS",
        "Entrega al menos una vez",
        "no es persistente",
        "estancados",
        "npm run worker",
        "npm run start:worker",
        '"queue": null',
    ]) {
        assert.ok(readme.includes(mention), mention);
    }
    assert.doesNotMatch(readme, /Cola de procesamiento, reintentos y notificaciones de las liquidaciones \(E3\.1, N5b/);
});

void test("R17: el esquema Health del OpenAPI describe services.queue y el bloque queue", () => {
    const health = (buildOpenApiDocument() as { components: { schemas: Record<string, unknown> } }).components.schemas
        .Health as {
        required: string[];
        properties: {
            services: { required: string[]; properties: { queue: { enum: string[] } } };
            queue: { nullable: boolean; required: string[] };
        };
    };
    assert.deepEqual(health.required, ["status", "timestamp", "services", "queue", "compute"]);
    assert.deepEqual(health.properties.services.required, ["database", "redis", "cache", "queue", "compute"]);
    assert.deepEqual(health.properties.services.properties.queue.enum, ["up", "degraded", "down", "disabled"]);
    assert.equal(health.properties.queue.nullable, true);
    assert.deepEqual(health.properties.queue.required, [
        "driver",
        "waiting",
        "active",
        "delayed",
        "failed",
        "deadLettered",
        "workers",
    ]);
});
