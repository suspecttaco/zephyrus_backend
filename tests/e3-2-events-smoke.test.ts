import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserRole } from "../src/domain/enums.js";
import { rows, startEntitiesApp, withEntities } from "./support/entities-support.js";
import { settlementWorld } from "./support/settlement-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const EVENTS = "/api/v1/eventos";
const AUDIT = "/api/v1/audit-logs";

interface SmokeLine {
    path: string;
    method: string;
    expected: number[];
    entregable: string;
    modulo: string;
    body: unknown;
}

function loadLines(): SmokeLine[] {
    const source = readFileSync(script, "utf8");
    const start = source.indexOf("const TODOS_LOS_ENDPOINTS = [");
    const end = source.indexOf("\n];", start);
    const literal = source.slice(source.indexOf("[", start), end + 2);
    return (JSON.parse(literal) as SmokeLine[]).filter((line) => line.entregable === "e3.2");
}

const skip = existsSync(script) ? false : `no existe ${script}`;

void test("R26: el smoke e3.2 tiene la linea de /eventos con 200, 401, 403 y 404 y body null", { skip }, () => {
    const lines = loadLines();
    const events = lines.filter((line) => line.path === EVENTS);
    assert.equal(events.length, 1);
    assert.equal(events[0].method, "GET");
    assert.equal(events[0].body, null);
    assert.deepEqual([...events[0].expected].sort(), [200, 401, 403, 404]);
    const audit = lines.filter((line) => line.path === AUDIT);
    assert.equal(audit.length, 1);
    assert.deepEqual([...audit[0].expected].sort(), [200, 401, 403, 404]);
});

void test("R26: anonima da 401 (esperado) y con un usuario real cada rol recibe 200", { skip }, async () => {
    await withEntities(async (app) => {
        const [line] = loadLines().filter((entry) => entry.path === EVENTS);
        const anonymous = await app.call(line.method, line.path);
        assert.equal(anonymous.status, 401);
        assert.ok(line.expected.includes(anonymous.status));
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.ok(id);
        for (const role of [UserRole.MEMBER, UserRole.HOUSEHOLD_ADMIN, UserRole.READER]) {
            const reply = await app.call(line.method, line.path, await app.actor(role));
            assert.equal(reply.status, 200, role);
            assert.ok(line.expected.includes(reply.status));
        }
        const feed = await app.call("GET", EVENTS, world.ana);
        assert.deepEqual(Object.keys(feed.body), ["data", "page", "limit", "total", "totalPages"]);
        assert.deepEqual(
            rows(feed.body).map((item) => item.type),
            ["settlement.created", "expense.created"],
        );
    });
});

void test(
    "R26: /audit-logs da 401 al anonimo desde N6b y 401 esta dentro de lo que el script espera",
    { skip },
    async () => {
        await withEntities(async (app) => {
            const [line] = loadLines().filter((entry) => entry.path === AUDIT);
            const reply = await app.call(line.method, line.path);
            assert.equal(reply.status, 401);
            assert.ok(line.expected.includes(reply.status));
        });
    },
);

void test(
    "R26: node scripts/smoke_test.js --deliverable=e3.2 aprueba las dos lineas del entregable (anonimo: 401 esperado)",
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
            const text = output.join("");
            const lines = text.split("\n");
            assert.ok(
                lines.some((line) => line.includes("[✓ APROBADO]") && line.includes(`${EVENTS} `)),
                text,
            );
            assert.ok(
                lines.some((line) => line.includes("[✓ APROBADO]") && line.includes(`${AUDIT} `)),
                text,
            );
            assert.deepEqual(
                lines.filter((line) => line.includes("[✗ FALLO]")),
                [],
                text,
            );
        } finally {
            await app.close();
        }
    },
);
