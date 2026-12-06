import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SettlementStatus, UserRole } from "../src/domain/enums.js";
import { rows } from "./support/entities-support.js";
import { startNotificationsApp, withNotifications } from "./support/notifications-support.js";
import { settlementWorld } from "./support/settlement-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const PATHS = ["/api/v1/notificaciones", "/api/v1/notificaciones/unread-count"];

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
    return (JSON.parse(literal) as SmokeLine[]).filter((line) => PATHS.includes(line.path));
}

const skip = existsSync(script) ? false : `no existe ${script}`;

void test(
    "R19: el smoke e3.1 tiene las dos lineas de notificaciones con 200, 401, 403 y 404 y body null",
    { skip },
    () => {
        const lines = loadLines();
        assert.deepEqual(lines.map((line) => line.path).sort(), [...PATHS].sort());
        for (const line of lines) {
            assert.equal(line.method, "GET");
            assert.equal(line.entregable, "e3.1");
            assert.equal(line.modulo, "Notificaciones");
            assert.equal(line.body, null);
            assert.deepEqual([...line.expected].sort(), [200, 401, 403, 404]);
        }
    },
);

void test(
    "R19: anonimas dan 401 (dentro de lo esperado) y con un usuario real dan 200 con la forma exacta",
    { skip },
    async () => {
        await withNotifications(async (app) => {
            const world = await settlementWorld(app);
            const id = await world.create();
            await world.patch(world.carla, id, SettlementStatus.NOTIFIED);
            await app.settle();
            for (const line of loadLines()) {
                const anonymous = await app.call(line.method, line.path);
                assert.equal(anonymous.status, 401, line.path);
                assert.ok(line.expected.includes(anonymous.status));
                const authed = await app.call(line.method, line.path, world.beto);
                assert.equal(authed.status, 200, line.path);
                assert.ok(line.expected.includes(authed.status));
            }
            const inbox = await app.call("GET", PATHS[0], world.beto);
            assert.deepEqual(Object.keys(inbox.body), ["data", "page", "limit", "total", "totalPages"]);
            assert.deepEqual(
                rows(inbox.body).map((item) => item.type),
                ["SETTLEMENT_NOTIFIED", "SETTLEMENT_CREATED"],
            );
            assert.deepEqual((await app.call("GET", PATHS[1], world.beto)).body, { unreadCount: 2 });
            assert.deepEqual((await app.call("GET", PATHS[1], world.carla)).body, { unreadCount: 1 });
        });
    },
);

void test(
    "R19: los roles global miembro, administrador y lector responden dentro de lo esperado, sin 5xx ni 405",
    { skip },
    async () => {
        await withNotifications(async (app) => {
            for (const role of [UserRole.MEMBER, UserRole.HOUSEHOLD_ADMIN, UserRole.READER]) {
                const who = await app.actor(role);
                for (const line of loadLines()) {
                    const reply = await app.call(line.method, line.path, who);
                    assert.ok(line.expected.includes(reply.status), `${role} ${line.path}: ${String(reply.status)}`);
                    assert.equal(reply.status, 200);
                }
            }
        });
    },
);

void test(
    "R19: node scripts/smoke_test.js --deliverable=e3.1 aprueba las dos lineas de notificaciones",
    { skip },
    async () => {
        const app = await startNotificationsApp();
        try {
            const url = new URL(app.baseURL);
            const output: string[] = [];
            await new Promise<number | null>((resolve, reject) => {
                const child = spawn(process.execPath, [script, "--deliverable=e3.1"], {
                    env: { ...process.env, HOST: url.hostname, PORT: url.port },
                });
                child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
                child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
                child.once("error", reject);
                child.once("close", resolve);
            });
            const text = output.join("");
            for (const route of PATHS) {
                const line = text
                    .split("\n")
                    .find((entry) => entry.includes("[✓ APROBADO]") && entry.includes(`${route} `));
                assert.ok(line, `${route}\n${text}`);
            }
            const failures = text
                .split("\n")
                .filter((line) => line.includes("[✗ FALLO]") && line.includes("notificaciones"));
            assert.deepEqual(failures, [], text);
        } finally {
            await app.close();
        }
    },
);
