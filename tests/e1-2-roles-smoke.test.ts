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
    return (JSON.parse(literal) as SmokeLine[]).filter((line) => line.entregable === "e1.2");
}

// Las listas de gastos, participaciones y liquidaciones exigen groupId o expenseId: sin él, con token, responden 400.
const REQUIRED_FILTER_LISTS = new Set([
    "GET /api/v1/gastos",
    "GET /api/v1/participaciongastos",
    "GET /api/v1/liquidacionpagos",
]);

function allowed(line: SmokeLine): number[] {
    return REQUIRED_FILTER_LISTS.has(`${line.method} ${line.path}`) ? [...line.expected, 400] : line.expected;
}

const skip = existsSync(script) ? false : `no existe ${script}`;

void test("las 30 líneas de E1.2 devuelven un código esperado y ningún 5xx sin token", { skip }, async () => {
    const lines = loadLines();
    assert.equal(lines.length, 30);
    await withEntities(async (app) => {
        for (const line of lines) {
            const reply = await app.call(line.method, line.path, undefined, line.body ?? undefined);
            assert.ok(reply.status < 500, `${line.method} ${line.path} -> ${String(reply.status)}`);
            assert.ok(line.expected.includes(reply.status), `${line.method} ${line.path} -> ${String(reply.status)}`);
            assert.equal(reply.status, 401);
        }
    });
});

for (const role of [UserRole.HOUSEHOLD_ADMIN, UserRole.MEMBER, UserRole.READER]) {
    void test(`las 30 líneas de E1.2 devuelven un código esperado y ningún 5xx con rol ${role}`, { skip }, async () => {
        const lines = loadLines();
        await withEntities(async (app) => {
            const actor: Actor = await app.actor(role);
            const seen = new Set<number>();
            for (const line of lines) {
                const reply = await app.call(line.method, line.path, actor, line.body ?? undefined);
                seen.add(reply.status);
                assert.ok(reply.status < 500, `${line.method} ${line.path} -> ${String(reply.status)}`);
                assert.ok(
                    allowed(line).includes(reply.status),
                    `${role}: ${line.method} ${line.path} -> ${String(reply.status)} (${allowed(line).join(", ")})`,
                );
            }
            assert.ok(!seen.has(401), "con token válido ninguna línea responde 401");
            if (role === UserRole.READER) assert.ok(seen.has(403), "el Lector recibe 403 al escribir");
            if (role === UserRole.HOUSEHOLD_ADMIN) assert.ok(seen.has(400) || seen.has(404));
        });
    });
}
