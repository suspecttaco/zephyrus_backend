import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const AUDIT = "/api/v1/audit-logs";
const skip = existsSync(script) ? false : `no existe ${script}`;

void test(
    "R22: la linea de /audit-logs del smoke e3.2 sigue en 200, 401, 403, 404 con body null y GET",
    { skip },
    () => {
        const source = readFileSync(script, "utf8");
        const start = source.indexOf("const TODOS_LOS_ENDPOINTS = [");
        const literal = source.slice(source.indexOf("[", start), source.indexOf("\n];", start) + 2);
        const line = (
            JSON.parse(literal) as {
                path: string;
                entregable: string;
                method: string;
                expected: number[];
                body: unknown;
            }[]
        ).find((candidate) => candidate.entregable === "e3.2" && candidate.path === AUDIT);
        assert.ok(line);
        assert.equal(line.method, "GET");
        assert.equal(line.body, null);
        assert.deepEqual([...line.expected].sort(), [200, 401, 403, 404]);
    },
);

void test("R22: tras un login fallido y un 403 reales el administrador los lee por ?accion= y por ?resultado=", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const reader = await app.actor(UserRole.READER);
        const unknown = await app.call("POST", "/api/v1/auth/login", undefined, {
            email: "fantasma@example.test",
            password: "Incorrecta99",
        });
        assert.equal(unknown.status, 401);
        assert.equal((await app.call("POST", "/api/v1/gastos", reader, {})).status, 403);

        const failed = await app.call("GET", `${AUDIT}?accion=auth.login_failed`, admin);
        assert.equal(failed.status, 200);
        assert.deepEqual(
            rows(failed.body).map((item) => [item.action, item.reason, item.outcome]),
            [["auth.login_failed", "unknown_subject", "failure"]],
        );
        const denied = await app.call("GET", `${AUDIT}?accion=access.denied`, admin);
        assert.deepEqual(
            rows(denied.body).map((item) => [item.reason, item.resource, item.actorId]),
            [["insufficient_role", "POST /api/v1/gastos", reader.user.id]],
        );
        for (const [resultado, count] of [
            ["failure", 1],
            ["denied", 1],
            ["throttled", 0],
        ] as const) {
            const reply = await app.call("GET", `${AUDIT}?resultado=${resultado}`, admin);
            assert.equal(reply.body.total, count, resultado);
        }
        assert.doesNotMatch(JSON.stringify(failed.body), /fantasma|example\.test/);
        assert.equal((await app.call("GET", AUDIT)).status, 401);
        assert.equal((await app.call("GET", AUDIT, reader)).status, 403);
    });
});
