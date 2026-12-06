import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";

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

function concurrencySection(lines: string[]): string[] {
    const start = lines.findIndex((line) => line.includes("2. Pruebas de Concurrencia"));
    const end = lines.findIndex((line, index) => index > start && line.includes("3. Validación"));
    assert.ok(start >= 0 && end > start, lines.join("\n"));
    return lines.slice(start + 1, end).filter((line) => line.includes("[✓") || line.includes("[✗"));
}

void test(
    "la prueba de concurrencia de la suite ofensiva oficial pasa y dos altas de hogar simultaneas sin cuerpo dan 400",
    { skip },
    async () => {
        const app = await startEntitiesApp();
        try {
            const section = concurrencySection(await runOffensiveSuite(app.baseURL));
            assert.equal(section.length, 1, section.join("\n"));
            assert.ok(section[0].includes("[✓ APROBADO]"), section.join("\n"));

            const password = "Clave-Centinela-1234";
            const email = "carrera-smoke@example.com";
            const registered = await app.send("POST", "/api/v1/auth/register", {
                body: { email, password, name: "Persona" },
            });
            assert.equal(registered.status, 201);
            const login = await app.send("POST", "/api/v1/auth/login", { body: { email, password } });
            const token = String(((await login.json()) as Body).accessToken);

            const replies = await Promise.all(
                Array.from({ length: 2 }, () => app.send("POST", "/api/v1/grupohogares", { token })),
            );
            assert.deepEqual(
                replies.map((reply) => reply.status),
                [400, 400],
            );
        } finally {
            await app.close();
        }
    },
);
