import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnTs } from "./support/process-helpers.js";

const JWT_SECRET = "composition-jwt-secret-0123456789-abcdefghijk";

interface ComputeHealth {
    services: { compute: string };
    compute: { driver: string; totalWorkers: number } | null;
}

interface Booted {
    base: string;
    stop: () => Promise<{ code: number | null; stdout: string }>;
}

async function boot(env: Record<string, string>): Promise<Booted> {
    const { child, exited, waitForOutput } = spawnTs("src/server.ts", [], {
        PORT: "0",
        PERSISTENCE_DRIVER: "memory",
        JWT_SECRET,
        ...env,
    });
    const [, port] = await waitForOutput(/"event":"server_started".*"port":(\d+)/);
    return {
        base: `http://127.0.0.1:${port}`,
        stop: async () => {
            child.kill("SIGTERM");
            return exited;
        },
    };
}

async function bootAndStop(env: Record<string, string>) {
    const { child, exited, waitForOutput } = spawnTs("src/server.ts", [], {
        PORT: "0",
        PERSISTENCE_DRIVER: "memory",
        JWT_SECRET,
        ...env,
    });
    const [, port] = await waitForOutput(/"event":"server_started".*"port":(\d+)/);
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/v1/health`)).json()) as ComputeHealth;
    child.kill("SIGTERM");
    return { health, result: await exited };
}

void test("R14: con COMPUTE_DRIVER=inline arranca, health informa degraded y SIGTERM termina con 0", async () => {
    const { health, result } = await bootAndStop({ COMPUTE_DRIVER: "inline" });
    assert.equal(health.services.compute, "degraded");
    assert.equal(health.compute?.driver, "inline");
    assert.equal(result.code, 0);
});

void test("R14: con workerpool por defecto health informa up y el apagado cierra el pool con 0", async () => {
    const { health, result } = await bootAndStop({ COMPUTE_MAX_WORKERS: "3" });
    assert.equal(health.services.compute, "up");
    assert.equal(health.compute?.driver, "workerpool");
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"event":"server_closed"/);
});

void test("R3/R14: una variable COMPUTE_* inválida aborta con 1 nombrándola y sin escuchar", async () => {
    for (const env of [{ COMPUTE_DRIVER: "threads" }, { COMPUTE_MIN_WORKERS: "5", COMPUTE_MAX_WORKERS: "2" }] as Record<
        string,
        string
    >[]) {
        const result = await spawnTs("src/server.ts", [], { PORT: "0", JWT_SECRET, ...env }).exited;
        assert.equal(result.code, 1);
        assert.match(result.stderr, /COMPUTE_/);
        assert.doesNotMatch(result.stdout, /server_started/);
    }
});

async function json(response: Response): Promise<Record<string, unknown>> {
    return (await response.json()) as Record<string, unknown>;
}

async function reportThroughServer(env: Record<string, string>): Promise<{ status: number; driver: string }> {
    const { base, stop } = await boot(env);
    try {
        const credentials = { email: "reportes@example.test", password: "clave-segura-1" };
        await fetch(`${base}/api/v1/auth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...credentials, name: "Reportes" }),
        });
        const login = await json(
            await fetch(`${base}/api/v1/auth/login`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(credentials),
            }),
        );
        const headers = { authorization: `Bearer ${String(login.accessToken)}`, "content-type": "application/json" };
        const group = await json(
            await fetch(`${base}/api/v1/grupohogares`, {
                method: "POST",
                headers,
                body: JSON.stringify({ name: "Casa" }),
            }),
        );
        const report = await fetch(`${base}/api/v1/reportes/balance?grupo=${String(group.id)}`, { headers });
        const health = (await (await fetch(`${base}/api/v1/health`)).json()) as ComputeHealth;
        return { status: report.status, driver: String(health.compute?.driver) };
    } finally {
        await stop();
    }
}

void test("R11: el pool que crea server.ts es el que usa createApp: un reporte por HTTP responde 200 con cada driver", async () => {
    assert.deepEqual(await reportThroughServer({ COMPUTE_MAX_WORKERS: "2" }), { status: 200, driver: "workerpool" });
    assert.deepEqual(await reportThroughServer({ COMPUTE_DRIVER: "inline" }), { status: 200, driver: "inline" });
});
