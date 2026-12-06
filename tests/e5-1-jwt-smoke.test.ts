import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { readJson } from "./helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "security_robustness_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;

async function runOffensiveSuite(baseURL: string): Promise<string[]> {
    const url = new URL(baseURL);
    const output: string[] = [];
    await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [script], {
            env: { ...process.env, HOST: url.hostname, PORT: url.port },
        });
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.once("error", reject);
        child.once("close", () => {
            resolve();
        });
    });
    return output.join("").split("\n");
}

function jwtSection(lines: string[]): string[] {
    const start = lines.findIndex((line) => line.includes("5. Verificación de Seguridad en Tokens JWT"));
    assert.ok(start >= 0, lines.join("\n"));
    const next = lines.findIndex((line, index) => index > start && /^--- \d+\./.test(line));
    return lines.slice(start + 1, next === -1 ? undefined : next).filter((line) => /\[✓|\[✗/.test(line));
}

void test(
    "la seccion de tokens JWT de la suite ofensiva oficial pasa y el flujo login, me, logout, me y logout se cumple",
    { skip },
    async () => {
        const app = await startAuthTestApp();
        try {
            const section = jwtSection(await runOffensiveSuite(app.baseURL));
            assert.ok(section.length >= 2, section.join("\n"));
            assert.deepEqual(
                section.filter((line) => line.includes("[✗")),
                [],
                section.join("\n"),
            );

            const credentials = { email: "jwt-smoke@example.com", password: "Clave1234", name: "Ana" };
            assert.equal((await app.register(credentials)).status, 201);
            const login = await app.login({ email: credentials.email, password: credentials.password });
            assert.equal(login.status, 200);
            const token = (await readJson(login)).accessToken as string;
            assert.equal((await app.me(token)).status, 200);
            assert.equal((await app.logout(token)).status, 204);
            assert.equal((await app.me(token)).status, 401);
            assert.equal((await app.logout(token)).status, 204);
        } finally {
            await app.close();
        }
    },
);
