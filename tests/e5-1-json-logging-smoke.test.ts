import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { captureConsole } from "./support/auth-support.js";
import { LEAKY_MESSAGE, SENTINELS, captureSentinelRun } from "./support/log-sentinels.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "security_robustness_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;

const OFFENSIVE_SECRETS = [
    "Password123!",
    "wrong_password_",
    "TOKEN_USUARIO_A_SIMULADO",
    "mass_assignment@uas.edu.mx",
    "brute_force_victim@uas.edu.mx",
];

class LeakyAccountRepository extends InMemoryAccountRepository {
    override findById(_id: string): never {
        throw new Error(LEAKY_MESSAGE);
    }
}

function runOffensiveSuite(baseURL: string): Promise<{ code: number | null; output: string }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script], {
            env: { ...process.env, HOST: url.hostname, PORT: url.port },
        });
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.once("error", reject);
        child.once("close", (code) => {
            resolve({ code, output: output.join("") });
        });
    });
}

void test(
    "la suite ofensiva oficial no deja secretos en las líneas de log y todas son JSON con nivel",
    { skip },
    async () => {
        const app = await startAuthTestApp({ overrides: { requestLogging: true } });
        const capture = captureConsole();
        let logs: string;
        let suite: { code: number | null; output: string };
        try {
            suite = await runOffensiveSuite(app.baseURL);
            await new Promise((resolve) => setTimeout(resolve, 50));
            logs = capture.output();
        } finally {
            capture.restore();
            await app.close();
        }
        assert.equal(suite.code, 0, suite.output);
        const lines = logs.split("\n").filter((line) => line.length > 0);
        assert.ok(lines.length >= 10, String(lines.length));
        for (const line of lines) {
            const entry = JSON.parse(line) as Record<string, unknown>;
            assert.ok(["debug", "info", "warn", "error"].includes(String(entry.level)), line);
            assert.equal(typeof entry.event, "string", line);
        }
        for (const secret of OFFENSIVE_SECRETS) assert.ok(!logs.includes(secret), secret);
        assert.doesNotMatch(logs, /Bearer |eyJ[A-Za-z0-9_-]+\./);
    },
);

void test("el recorrido con centinelas únicos no escribe ninguno en ninguna salida de consola", async () => {
    const { output, accessToken } = await captureSentinelRun(() =>
        startAuthTestApp({ overrides: { requestLogging: true, accountRepository: new LeakyAccountRepository() } }),
    );
    assert.match(output, /"event":"http_error"/);
    for (const [name, sentinel] of Object.entries(SENTINELS)) assert.ok(!output.includes(sentinel), name);
    assert.ok(!output.includes(accessToken));
});
