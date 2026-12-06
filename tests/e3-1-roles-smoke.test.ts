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
const MACHINE_PREFIX = "/api/v1/liquidacionpagos/1/";
const EXPECTED = [200, 400, 401, 403, 404, 422];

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
        (line) => line.entregable === "e3.1" && line.path.startsWith(MACHINE_PREFIX),
    );
}

const skip = existsSync(script) ? false : `no existe ${script}`;

void test(
    "R16: las lineas de maquina de estados del smoke e3.1 declaran 200, 400, 401, 403, 404 y 422",
    { skip },
    () => {
        const lines = loadLines();
        assert.equal(lines.length, 6);
        for (const line of lines) {
            assert.equal(line.method, "PATCH", line.path);
            assert.deepEqual([...line.expected].sort(), EXPECTED, line.path);
        }
        const suffixes = lines.map((line) => line.path.slice(MACHINE_PREFIX.length)).sort();
        assert.deepEqual(suffixes, [
            "anulada",
            "calculada_pendiente",
            "estado",
            "notificada",
            "pagada_en_revision",
            "verificada_liquidada",
        ]);
    },
);

void test("R16: sin token cada linea responde 401, tambien con el cuerpo del smoke", { skip }, async () => {
    await withEntities(async (app) => {
        for (const line of loadLines()) {
            assert.equal((await app.call(line.method, line.path, undefined, line.body)).status, 401, line.path);
        }
    });
});

void test("R16: el rol lector global recibe 403 en las seis rutas de transicion", { skip }, async () => {
    await withEntities(async (app) => {
        const reader = await app.actor(UserRole.READER);
        const lines = loadLines();
        assert.equal(lines.length, 6);
        for (const line of lines) {
            assert.equal((await app.call(line.method, line.path, reader, line.body)).status, 403, line.path);
        }
    });
});

void test(
    "R16: miembro y administrador global responden dentro del conjunto esperado, sin 5xx ni 405",
    { skip },
    async () => {
        await withEntities(async (app) => {
            const member = await app.actor(UserRole.MEMBER);
            const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
            for (const line of loadLines()) {
                for (const [name, who] of [
                    ["miembro", member],
                    ["administrador", admin],
                ] as const) {
                    const status = (await app.call(line.method, line.path, who, line.body)).status;
                    assert.ok(line.expected.includes(status), `${name} ${line.path}: ${String(status)}`);
                    assert.ok(status < 500 && status !== 405, `${name} ${line.path}: ${String(status)}`);
                }
            }
        });
    },
);

void test(
    "R16: el id 1 del smoke da 403 al miembro y 404 al administrador global en las cinco transiciones",
    { skip },
    async () => {
        await withEntities(async (app) => {
            const member = await app.actor(UserRole.MEMBER);
            const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
            for (const line of loadLines().filter((entry) => !entry.path.endsWith("/estado"))) {
                assert.equal((await app.call(line.method, line.path, member, line.body)).status, 403, line.path);
                assert.equal((await app.call(line.method, line.path, admin, line.body)).status, 404, line.path);
            }
        });
    },
);

void test(
    "R16/R18: la linea oficial PATCH /liquidacionpagos/1/estado con { estado: CONFIRMADO } da 401 anonimo, 403 lector y 400 a miembro y administrador",
    { skip },
    async () => {
        const line = loadLines().find((entry) => entry.path.endsWith("/estado"));
        assert.ok(line);
        assert.deepEqual(line.body, { estado: "CONFIRMADO" });
        await withEntities(async (app) => {
            const reader = await app.actor(UserRole.READER);
            const member = await app.actor(UserRole.MEMBER);
            const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
            const status = async (who?: typeof member) =>
                (await app.call(line.method, line.path, who, line.body)).status;
            assert.equal(await status(undefined), 401);
            assert.equal(await status(reader), 403);
            assert.equal(await status(member), 400);
            assert.equal(await status(admin), 400);
            const valid = { estado: "NOTIFIED" };
            assert.equal((await app.call(line.method, line.path, member, valid)).status, 403);
            assert.equal((await app.call(line.method, line.path, admin, valid)).status, 404);
        });
    },
);

void test(
    "R16: node scripts/smoke_test.js --deliverable=e3.1 no falla en las lineas de maquina de estados",
    { skip },
    async () => {
        const app = await startEntitiesApp();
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
            const failures = text.split("\n").filter((line) => line.includes("[✗ FALLO]"));
            // Las lineas de notificaciones son de N5b/N5c: solo se exige la maquina de estados.
            const machineFailures = failures.filter((line) => line.includes("/api/v1/liquidacionpagos/1/"));
            assert.deepEqual(machineFailures, [], text);
            assert.match(text, /\[✓ APROBADO\][^\n]*\/api\/v1\/liquidacionpagos\/1\/notificada/u, text);
        } finally {
            await app.close();
        }
    },
);
