import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserRole } from "../src/domain/enums.js";
import { startEntitiesApp, withEntities } from "./support/entities-support.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");

interface SmokeLine {
    path: string;
    method: string;
    expected: number[];
    entregable: string;
    body: unknown;
}

function loadLines(): SmokeLine[] {
    const source = readFileSync(script, "utf8");
    const start = source.indexOf("const TODOS_LOS_ENDPOINTS = [");
    const end = source.indexOf("\n];", start);
    const literal = source.slice(source.indexOf("[", start), end + 2);
    return (JSON.parse(literal) as SmokeLine[]).filter(
        (line) => line.entregable === "e2.2" && line.path === "/api/v1/liquidaciones/saldar",
    );
}

const skip = existsSync(script) ? false : `no existe ${script}`;

void test("la línea de saldar del smoke de E2.2 declara 201, 401, 403 y 409", { skip }, () => {
    const lines = loadLines();
    assert.equal(lines.length, 1);
    assert.deepEqual([...lines[0].expected].sort(), [201, 401, 403, 409]);
    assert.equal(lines[0].method, "POST");
    assert.deepEqual(lines[0].body, {});
});

void test(
    "saldar con el cuerpo del smoke: 401 sin token, 403 al lector y 400 a miembro y administrador",
    { skip },
    async () => {
        await withEntities(async (app) => {
            const [line] = loadLines();
            assert.equal((await app.call(line.method, line.path, undefined, line.body)).status, 401);
            const reader = await app.actor(UserRole.READER);
            assert.equal((await app.call(line.method, line.path, reader, line.body)).status, 403);
            for (const role of [UserRole.MEMBER, UserRole.HOUSEHOLD_ADMIN]) {
                const actor = await app.actor(role);
                const reply = await app.call(line.method, line.path, actor, line.body);
                assert.equal(reply.status, 400, role);
            }
        });
    },
);

void test(
    "node scripts/smoke_test.js --deliverable=e2.2 no tiene fallos contra el servidor real",
    { skip },
    async () => {
        const app = await startEntitiesApp();
        try {
            const url = new URL(app.baseURL);
            const output: string[] = [];
            const code = await new Promise<number | null>((resolve, reject) => {
                const child = spawn(process.execPath, [script, "--deliverable=e2.2"], {
                    env: { ...process.env, HOST: url.hostname, PORT: url.port },
                });
                child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
                child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
                child.once("error", reject);
                child.once("close", resolve);
            });
            const text = output.join("");
            assert.equal(code, 0, text);
            assert.doesNotMatch(text, /\[✗ FALLO\]/u, text);
            assert.match(text, /41 de 41 aplicables/, text);
        } finally {
            await app.close();
        }
    },
);
