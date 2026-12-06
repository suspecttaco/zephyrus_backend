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
const AUDIT = "/api/v1/audit-logs";

interface SmokeLine {
    path: string;
    method: string;
    expected: number[];
    entregable: string;
    modulo: string;
    body: unknown;
}

function auditLine(): SmokeLine {
    const source = readFileSync(script, "utf8");
    const start = source.indexOf("const TODOS_LOS_ENDPOINTS = [");
    const end = source.indexOf("\n];", start);
    const literal = source.slice(source.indexOf("[", start), end + 2);
    const lines = (JSON.parse(literal) as SmokeLine[]).filter(
        (line) => line.entregable === "e3.2" && line.path === AUDIT,
    );
    assert.equal(lines.length, 1);
    return lines[0];
}

const skip = existsSync(script) ? false : `no existe ${script}`;

void test("R20: el smoke e3.2 tiene la linea de /audit-logs con 200, 401, 403 y 404 y body null", { skip }, () => {
    const line = auditLine();
    assert.equal(line.method, "GET");
    assert.equal(line.body, null);
    assert.deepEqual([...line.expected].sort(), [200, 401, 403, 404]);
});

void test(
    "R20: el anonimo da 401 (esperado por el script), un administrador 200 y un miembro 403",
    { skip },
    async () => {
        await withEntities(async (app) => {
            const line = auditLine();
            const anonymous = await app.call(line.method, line.path);
            assert.equal(anonymous.status, 401);
            assert.ok(line.expected.includes(anonymous.status));
            const admin = await app.call(line.method, line.path, await app.actor(UserRole.HOUSEHOLD_ADMIN));
            assert.equal(admin.status, 200);
            assert.ok(line.expected.includes(admin.status));
            const member = await app.call(line.method, line.path, await app.actor(UserRole.MEMBER));
            assert.equal(member.status, 403);
            assert.ok(line.expected.includes(member.status));
            const reader = await app.call(line.method, line.path, await app.actor(UserRole.READER));
            assert.equal(reader.status, 403);
        });
    },
);

void test(
    "R20: node scripts/smoke_test.js --deliverable=e3.2 aprueba la linea de /audit-logs con 401 anonimo",
    { skip },
    async () => {
        const app = await startEntitiesApp();
        try {
            const url = new URL(app.baseURL);
            const output: string[] = [];
            await new Promise<number | null>((resolve, reject) => {
                const child = spawn(process.execPath, [script, "--deliverable=e3.2"], {
                    env: { ...process.env, HOST: url.hostname, PORT: url.port },
                });
                child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
                child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
                child.once("error", reject);
                child.once("close", resolve);
            });
            const lines = output.join("").split("\n");
            const audit = lines.find((line) => line.includes(`${AUDIT} `));
            assert.ok(audit, output.join(""));
            assert.ok(audit.includes("[✓ APROBADO]"), audit);
            assert.ok(audit.includes("401"), audit);
            assert.deepEqual(
                lines.filter((line) => line.includes("[✗ FALLO]")),
                [],
                output.join(""),
            );
        } finally {
            await app.close();
        }
    },
);

void test(
    "R22: el administrador sigue viendo 200 en la linea del smoke aunque haya entradas de seguridad y el miembro 403 deja su fila",
    { skip },
    async () => {
        await withEntities(async (app) => {
            const line = auditLine();
            const member = await app.actor(UserRole.MEMBER);
            assert.equal((await app.call(line.method, line.path, member)).status, 403);
            const admin = await app.call(line.method, line.path, await app.actor(UserRole.HOUSEHOLD_ADMIN));
            assert.equal(admin.status, 200);
            assert.ok(line.expected.includes(admin.status));
            assert.equal(admin.body.total, 1);
        });
    },
);
