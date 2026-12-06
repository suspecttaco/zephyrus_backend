import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const JWT_SECRET = "smoke-jwt-secret-0123456789-abcdefghijklm";
const WATCHDOG_MS = 90_000;
const ALLOWED_FAILURES = new Set(["/api/docs"]);

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (address === null || typeof address === "string") {
                reject(new Error("no se pudo obtener un puerto libre"));
                return;
            }
            server.close(() => {
                resolve(address.port);
            });
        });
    });
}

interface Collected {
    code: number | null;
    stdout: string;
}

function collect(child: ReturnType<typeof spawn>): { done: Promise<Collected>; output: () => string } {
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
    });
    const done = new Promise<Collected>((resolve) => {
        child.on("exit", (code) => {
            resolve({ code, stdout });
        });
    });
    return { done, output: () => stdout };
}

async function runSmoke(
    port: number,
    deliverable: string,
): Promise<{ code: number | null; lines: string[]; stdout: string }> {
    const smoke = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
        env: { PATH: process.env.PATH ?? "", PORT: String(port), HOST: "127.0.0.1" },
    });
    const smokeRun = collect(smoke);
    const watchdog = setTimeout(() => {
        smoke.kill("SIGKILL");
    }, WATCHDOG_MS);
    const result = await smokeRun.done;
    clearTimeout(watchdog);
    return { code: result.code, lines: result.stdout.split("\n"), stdout: result.stdout };
}

const probed = (lines: string[]): string[] => lines.filter((line) => /\[[✓✗] /u.test(line));
const failedRoutes = (lines: string[]): string[] =>
    lines.filter((line) => line.includes("[✗ FALLO]")).map((line) => /\s(\/\S*)\s+->/.exec(line)?.[1] ?? line);
const serverErrors = (lines: string[]): string[] =>
    lines.filter((line) => /-> HTTP 5\d\d|TIMEOUT|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up/.test(line));

void test(
    "el smoke oficial supera los 6 endpoints de E1.1, los 36 de E1.2, los 40 de E2.1 y el conjunto completo solo falla en /api/docs, sin 5xx",
    { skip: existsSync(script) ? false : `no existe ${script}` },
    async () => {
        const port = await getFreePort();
        const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
            cwd: root,
            env: {
                PATH: process.env.PATH ?? "",
                PORT: String(port),
                JWT_SECRET,
                PERSISTENCE_DRIVER: "memory",
                PASSWORD_HASH_COST: "12",
            },
        });
        const serverRun = collect(server);
        try {
            const deadline = Date.now() + 30_000;
            while (!serverRun.output().includes("server_started")) {
                if (Date.now() > deadline || server.exitCode !== null) {
                    throw new Error(`el servidor no escuchó\n${serverRun.output()}`);
                }
                await new Promise((resolve) => setTimeout(resolve, 25));
            }

            const e11 = await runSmoke(port, "e1.1");
            assert.equal(e11.code, 0, e11.stdout);
            assert.equal(probed(e11.lines).length, 6, "E1.1 debe probar 6 endpoints");
            assert.deepEqual(failedRoutes(e11.lines), []);
            assert.deepEqual(serverErrors(e11.lines), []);

            const e12 = await runSmoke(port, "e1.2");
            assert.equal(e12.code, 0, e12.stdout);
            assert.equal(probed(e12.lines).length, 36, "E1.2 acumula los 6 de E1.1 y 30 propios");
            assert.deepEqual(failedRoutes(e12.lines), []);
            assert.deepEqual(serverErrors(e12.lines), []);

            const e21 = await runSmoke(port, "e2.1");
            assert.equal(e21.code, 0, e21.stdout);
            assert.equal(probed(e21.lines).length, 40, "E2.1 acumula los 36 de E1.2 y 4 propios");
            assert.deepEqual(failedRoutes(e21.lines), []);
            assert.deepEqual(serverErrors(e21.lines), []);

            const all = await runSmoke(port, "all");
            assert.equal(all.code, 0, all.stdout);
            assert.ok(probed(all.lines).length >= 58, "el conjunto completo debe probar al menos 58 endpoints");
            assert.deepEqual(serverErrors(all.lines), []);
            for (const route of failedRoutes(all.lines)) {
                assert.ok(ALLOWED_FAILURES.has(route), `fallo inesperado: ${route}`);
            }
        } finally {
            server.kill("SIGTERM");
            await serverRun.done;
        }
    },
);
