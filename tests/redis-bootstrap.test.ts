import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnTs } from "./support/process-helpers.js";

const JWT_SECRET = "bootstrap-jwt-secret-0123456789-abcdefghijk";
const DEAD_REDIS = "redis://127.0.0.1:1";

function startServer(env: Record<string, string>) {
    const server = spawnTs("src/server.ts", [], {
        PERSISTENCE_DRIVER: "memory",
        PORT: "0",
        JWT_SECRET,
        ...env,
    });
    const port = async (): Promise<string> => {
        const match = await server.waitForOutput(/"event":"server_started".*"port":(\d+)/);
        return match[1];
    };
    return { ...server, port };
}

async function readServices(port: string): Promise<unknown> {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    assert.equal(response.status, 200);
    return ((await response.json()) as { services: unknown }).services;
}

void test("con Redis inalcanzable el servidor escucha, avisa una sola vez y reporta redis down", async () => {
    const server = startServer({ REDIS_URL: DEAD_REDIS });
    const port = await server.port();
    await new Promise((resolve) => setTimeout(resolve, 1800));
    assert.deepEqual(await readServices(port), {
        database: "disabled",
        redis: "down",
        cache: "degraded",
        queue: "down",
        compute: "up",
    });
    server.child.kill("SIGTERM");
    const result = await server.exited;
    assert.equal(result.code, 0);
    assert.equal(result.stderr.match(/"event":"redis_unavailable"/g)?.length, 1);
    assert.ok(!result.stderr.includes(DEAD_REDIS));
});

void test("sin REDIS_URL no se crea cliente, no se escribe nada sobre Redis y la salud dice disabled", async () => {
    const server = startServer({});
    const port = await server.port();
    assert.deepEqual(await readServices(port), {
        database: "disabled",
        redis: "disabled",
        cache: "degraded",
        queue: "degraded",
        compute: "up",
    });
    server.child.kill("SIGTERM");
    const result = await server.exited;
    assert.equal(result.code, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /redis/i);
});

void test("una REDIS_URL inválida aborta con código 1 antes de escuchar y sin repetir el valor", async () => {
    const server = startServer({ REDIS_URL: "redis://u:SECRETSENTINEL@h:99999" });
    const result = await server.exited;
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout, /server_started/);
    assert.match(result.stderr, /REDIS_URL/);
    assert.ok(!(result.stdout + result.stderr).includes("SECRETSENTINEL"));
});

void test("SIGTERM con Redis ausente termina con código 0 en menos de 5 segundos", async () => {
    const server = startServer({ REDIS_URL: DEAD_REDIS });
    await server.port();
    const start = Date.now();
    server.child.kill("SIGTERM");
    const result = await server.exited;
    assert.equal(result.code, 0);
    assert.ok(Date.now() - start < 5000);
});

void test("R10: una variable CACHE_* inválida aborta con código 1 antes de escuchar y sin repetir el valor", async () => {
    const server = startServer({ CACHE_TTL_LIST_SECONDS: "SECRETSENTINEL" });
    const result = await server.exited;
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout, /server_started/);
    assert.match(result.stderr, /CACHE_TTL_LIST_SECONDS/);
    assert.ok(!(result.stdout + result.stderr).includes("SECRETSENTINEL"));
});

void test("R12: con CACHE_ENABLED=false la salud dice cache disabled", async () => {
    const off = startServer({ CACHE_ENABLED: "false" });
    assert.deepEqual(await readServices(await off.port()), {
        database: "disabled",
        redis: "disabled",
        cache: "disabled",
        queue: "degraded",
        compute: "up",
    });
    off.child.kill("SIGTERM");
    assert.equal((await off.exited).code, 0);
});
