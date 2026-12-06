import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "official", "smoke_test.js");

interface SmokeLine {
    path: string;
    method: string;
    name: string;
    expected: number[];
    entregable: string;
    body: unknown;
}

function loadLines(): SmokeLine[] {
    const source = readFileSync(script, "utf8");
    const start = source.indexOf("const TODOS_LOS_ENDPOINTS = [");
    const end = source.indexOf("\n];", start);
    const literal = source.slice(source.indexOf("[", start), end + 2);
    return (JSON.parse(literal) as SmokeLine[]).filter((line) => line.entregable === "e2.1");
}

const skip = existsSync(script) ? false : `no existe ${script}`;
const EXPECTED = [200, 400, 401, 403];

void test("las 4 líneas de E2.1 declaran 200, 400, 401 y 403 como códigos esperados", { skip }, () => {
    const lines = loadLines();
    assert.equal(lines.length, 4);
    for (const line of lines) assert.deepEqual([...line.expected].sort(), EXPECTED, line.path);
});

void test("las 4 líneas de E2.1 responden 401 sin token", { skip }, async () => {
    await withEntities(async (app) => {
        for (const line of loadLines()) {
            const reply = await app.call(line.method, line.path, undefined, line.body ?? undefined);
            assert.equal(reply.status, 401, `${line.method} ${line.path}`);
        }
    });
});

for (const role of [UserRole.HOUSEHOLD_ADMIN, UserRole.MEMBER, UserRole.READER]) {
    void test(`las 4 líneas de E2.1 devuelven un código esperado y ningún 5xx con rol ${role}`, { skip }, async () => {
        await withEntities(async (app) => {
            const actor: Actor = await app.actor(role);
            const seen = new Set<number>();
            for (const line of loadLines()) {
                const reply = await app.call(line.method, line.path, actor, line.body ?? undefined);
                seen.add(reply.status);
                assert.ok(reply.status < 500, `${line.method} ${line.path} -> ${String(reply.status)}`);
                assert.ok(
                    EXPECTED.includes(reply.status),
                    `${role}: ${line.method} ${line.path} -> ${String(reply.status)}`,
                );
            }
            assert.deepEqual([...seen], [400], "con token y sin hogar válido las cuatro líneas responden 400");
        });
    });
}

void test("las consultas del smoke de E2.1 con un hogar real responden 200 y con uno ajeno 403", { skip }, async () => {
    await withEntities(async (app) => {
        const owner = await app.actor();
        const stranger = await app.actor();
        const group = await app.seedGroup(owner.user);
        const filters = [
            `/api/v1/gastos?grupo=${group.id}&mes=1`,
            `/api/v1/gastos?grupo=${group.id}&page=1&limit=10&sortBy=id&order=DESC`,
            `/api/v1/liquidaciones?grupo=${group.id}&pendiente=true`,
            `/api/v1/liquidaciones?grupo=${group.id}&page=1&limit=10&sortBy=id&order=DESC`,
        ];
        for (const url of filters) {
            assert.equal((await app.call("GET", url, owner)).status, 200, url);
            assert.equal((await app.call("GET", url, stranger)).status, 403, url);
            assert.equal((await app.call("GET", url)).status, 401, url);
        }
    });
});
