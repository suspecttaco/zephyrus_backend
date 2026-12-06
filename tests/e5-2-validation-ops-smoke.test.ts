import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountType } from "../src/domain/enums.js";
import { startEntitiesApp } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { captureConsole } from "./support/auth-support.js";
import { spawnTs } from "./support/process-helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;
const SMOKE_TIMEOUT_MS = 120_000;

async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
        env: { ...process.env, HOST: url.hostname, PORT: url.port },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const code = await Promise.race([
            new Promise<number | null>((resolve, reject) => {
                child.once("error", reject);
                child.once("close", resolve);
            }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`el smoke oficial superó ${String(SMOKE_TIMEOUT_MS)} ms`));
                }, SMOKE_TIMEOUT_MS);
            }),
        ]);
        return { code, lines: output.join("").split("\n") };
    } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
            const closed = new Promise<void>((resolve) =>
                child.once("close", () => {
                    resolve();
                }),
            );
            child.kill("SIGKILL");
            await closed;
        }
    }
}

void test("R3: el dueno con el id en mayusculas recibe lo mismo que con minusculas; el ajeno y el mal formado, el 404 uniforme", async () => {
    await withInstallmentWorld(async (world, app) => {
        const account = await world.card(world.ana, 50_000, AccountType.CREDIT);
        const lower = await app.call("GET", `/api/v1/accounts/${account.id}`, world.ana);
        const upper = await app.call("GET", `/api/v1/accounts/${account.id.toUpperCase()}`, world.ana);
        assert.equal(lower.status, 200);
        assert.deepEqual([upper.status, upper.body], [lower.status, lower.body]);

        const summary = await app.call("GET", `/api/v1/cuentas/${account.id.toUpperCase()}/resumen`, world.ana);
        assert.equal(summary.status, 200);

        const stranger = await app.call("GET", `/api/v1/accounts/${account.id.toUpperCase()}`, world.beto);
        const malformed = await app.call("GET", "/api/v1/accounts/no-es-un-uuid", world.ana);
        const ghost = await app.call("GET", "/api/v1/accounts/00000000-0000-4000-8000-00000000dead", world.beto);
        assert.deepEqual([stranger.status, malformed.status, ghost.status], [404, 404, 404]);
        assert.deepEqual(stranger.body, ghost.body);
        assert.deepEqual(malformed.body, ghost.body);
    });
});

void test("R10: la salud pasa a degraded con la base caida, vuelve a ok al recuperarse y la ruta heredada no cambia", async () => {
    let databaseUp = true;
    const app = await startEntitiesApp({
        health: { database: () => (databaseUp ? Promise.resolve() : Promise.reject(new Error("caida"))) },
    });
    const capture = captureConsole();
    const observed: [number, unknown, unknown][] = [];
    try {
        for (const next of [true, false, true]) {
            databaseUp = next;
            const response = await fetch(`${app.baseURL}/api/v1/health`);
            const body = (await response.json()) as { status: string; services: { database: string } };
            observed.push([response.status, body.status, body.services.database]);
        }
        const legacy = await fetch(`${app.baseURL}/api/health`);
        assert.deepEqual([legacy.status, await legacy.json()], [200, { status: "ok" }]);
    } finally {
        capture.restore();
        await app.close();
    }
    assert.deepEqual(observed, [
        [200, "ok", "up"],
        [200, "degraded", "down"],
        [200, "ok", "up"],
    ]);
    const events = capture
        .output()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => (JSON.parse(line) as { event: string }).event);
    assert.deepEqual(
        events.filter((event) => event.startsWith("health_database")),
        ["health_database_down", "health_database_recovered"],
    );
});

void test("R6: el arranque real del servidor deja la linea operativa server_started y el apagado server_closed, ambas JSON", async () => {
    const server = spawnTs("src/server.ts", [], {
        PERSISTENCE_DRIVER: "memory",
        PORT: "0",
        JWT_SECRET: "smoke-validation-ops-0123456789-abcdefghij",
    });
    try {
        const [line] = await server.waitForOutput(/\{[^\n]*"event":"server_started"[^\n]*\}/);
        const started = JSON.parse(line) as Record<string, unknown>;
        assert.deepEqual(
            [started.level, started.driver, typeof started.port, typeof started.pid],
            ["info", "memory", "number", "number"],
        );
        server.child.kill("SIGTERM");
        assert.equal((await server.exited).code, 0);
        assert.match(server.output(), /"event":"server_closed"/);
    } finally {
        server.child.kill("SIGKILL");
    }
});

for (const deliverable of ["e5.2", "all"]) {
    void test(
        `R22: el smoke oficial ${deliverable} sigue sin fallos con validacion de parametros y salud degradada montadas`,
        { skip },
        async () => {
            const app = await startEntitiesApp();
            try {
                const { code, lines } = await runOfficialSmoke(app.baseURL, deliverable);
                assert.deepEqual(
                    lines.filter((line) => line.includes("[✗ FALLO]")),
                    [],
                    lines.join("\n"),
                );
                assert.equal(code, 0);
            } finally {
                await app.close();
            }
        },
    );
}
