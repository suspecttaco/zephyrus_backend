import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;

async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const code = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
            env: { ...process.env, HOST: url.hostname, PORT: url.port },
        });
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.once("error", reject);
        child.once("close", resolve);
    });
    return { code, lines: output.join("").split("\n") };
}

void test(
    "el smoke oficial de BOLA/IDOR pasa y un ajeno recibe 403 sobre un hogar real y sobre uno inexistente",
    { skip },
    async () => {
        const app = await startEntitiesApp();
        try {
            const { code, lines } = await runOfficialSmoke(app.baseURL, "e5.1");
            assert.deepEqual(
                lines.filter((line) => line.includes("[✗ FALLO]")),
                [],
                lines.join("\n"),
            );
            assert.ok(
                lines.some((line) => line.includes("BOLA")),
                lines.join("\n"),
            );
            assert.equal(code, 0);

            const call = async (method: string, route: string, token?: string, body?: unknown) => {
                const response = await app.send(method, route, { token, body });
                const text = await response.text();
                return {
                    status: response.status,
                    headers: response.headers,
                    body: (text ? JSON.parse(text) : {}) as Body,
                };
            };
            const password = "Clave-Centinela-1234";
            const join = async (email: string) => {
                const registered = await call("POST", "/api/v1/auth/register", undefined, {
                    email,
                    password,
                    name: "Persona",
                });
                assert.equal(registered.status, 201, JSON.stringify(registered.body));
                const login = await call("POST", "/api/v1/auth/login", undefined, { email, password });
                const token = String(login.body.accessToken);
                const me = await call("GET", "/api/v1/auth/me", token);
                return { token, id: ((me.body.data ?? me.body) as { id: string }).id };
            };
            const owner = await join("duena-bola@example.com");
            const stranger = await join("ajena-bola@example.com");
            const group = await call("POST", "/api/v1/grupohogares", owner.token, { name: "Casa" });
            const groupId = String(group.body.id);
            const ghost = "00000000-0000-0000-0000-000000000000";

            assert.equal((await call("GET", `/api/v1/grupohogares/${groupId}`, owner.token)).status, 200);
            const foreign = await call("GET", `/api/v1/grupohogares/${groupId}`, stranger.token);
            const missing = await call("GET", `/api/v1/grupohogares/${ghost}`, stranger.token);
            assert.equal(foreign.status, 403);
            assert.equal(missing.status, 403);
            assert.deepEqual(foreign.body, missing.body);
            assert.equal((await call("GET", `/api/v1/grupohogares/${groupId}`)).status, 401);
            assert.equal((await call("GET", `/api/v1/grupohogares/${ghost}`)).status, 401);

            assert.equal(
                (await call("PUT", `/api/v1/usuarios/${owner.id}`, stranger.token, { accion: "tamper" })).status,
                403,
            );
            assert.equal(
                (await call("PUT", `/api/v1/usuarios/${owner.id}`, undefined, { accion: "tamper" })).status,
                401,
            );
            assert.equal(
                (await call("PATCH", `/api/v1/usuarios/${owner.id}`, stranger.token, { name: "Otro" })).status,
                403,
            );
            const profile = await call("GET", `/api/v1/usuarios/${owner.id}`, owner.token);
            assert.equal(profile.status, 200);
            assert.equal(profile.body.name, "Persona");

            const preferences = `/api/v1/usuarios/${owner.id}/preferencias`;
            assert.equal((await call("GET", preferences, owner.token)).status, 200);
            assert.equal((await call("GET", preferences, stranger.token)).status, 404);
            assert.equal((await call("PATCH", preferences, stranger.token, { currency: "USD" })).status, 404);
            assert.equal((await call("PATCH", preferences, undefined, { currency: "USD" })).status, 401);
            assert.equal((await call("GET", preferences, owner.token)).body.currency, "MXN");
        } finally {
            await app.close();
        }
    },
);
