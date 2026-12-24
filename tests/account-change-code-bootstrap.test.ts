import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnTs } from "./support/process-helpers.js";

const EMAIL = "ana@example.test";
const PASSWORD = "Clave-segura-1";

async function mailed(outbox: string, pattern: RegExp): Promise<string> {
    for (let round = 0; round < 400; round += 1) {
        for (const file of (await readdir(outbox)).filter((name) => name.endsWith(".json"))) {
            const mail = JSON.parse(await readFile(join(outbox, file), "utf8")) as { text: string };
            const match = pattern.exec(mail.text);
            if (match) return match[1];
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`no llegó ningún correo con ${String(pattern)}`);
}

async function withServer(env: Record<string, string>, body: (base: string) => Promise<void>): Promise<void> {
    const server = spawnTs("src/server.ts", [], {
        PERSISTENCE_DRIVER: "memory",
        JWT_SECRET: "bootstrap-jwt-secret-0123456789-abcdefghijk",
        PORT: "0",
        ...env,
    });
    try {
        const [, port] = await server.waitForOutput(/"event":"server_started".*"port":(\d+)/);
        await body(`http://127.0.0.1:${port}/api/v1`);
    } finally {
        server.child.kill("SIGTERM");
        await server.exited;
    }
}

const post = async (base: string, path: string, body: unknown, token?: string) => {
    const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
};

const register = async (base: string): Promise<string> => {
    const created = await post(base, "/auth/register", { email: EMAIL, password: PASSWORD, name: "Ana" });
    assert.equal(created.status, 201);
    return String(created.body.accessToken);
};

void test("R11, R25: el servidor real exige el código y su worker lo envía al buzón", async () => {
    const outbox = await mkdtemp(join(tmpdir(), "outbox-"));
    try {
        const env = { MAIL_DRIVER: "file", MAIL_OUTBOX_DIR: outbox, APP_PUBLIC_URL: "http://localhost:4200" };
        await withServer(env, async (base) => {
            const access = await register(base);
            const link = await mailed(outbox, /#token=([A-Za-z0-9_-]{43})/);
            assert.equal((await post(base, "/auth/email-verification/confirm", { token: link })).status, 204);
            const asked = { purpose: "password", currentPassword: PASSWORD };
            assert.equal((await post(base, "/auth/change-code", asked, access)).status, 202);
            const code = await mailed(outbox, /Código: (\d{6})/);
            const change = { currentPassword: PASSWORD, newPassword: "Otra-clave-segura-2" };
            assert.equal((await post(base, "/auth/password", change, access)).status, 422);
            assert.equal((await post(base, "/auth/password", { ...change, code }, access)).status, 200);
        });
    } finally {
        await rm(outbox, { recursive: true, force: true });
    }
});

void test("R24: con MAIL_DRIVER=none el servidor real no pide código", async () => {
    await withServer({ MAIL_DRIVER: "none" }, async (base) => {
        const access = await register(base);
        const asked = { purpose: "password", currentPassword: PASSWORD };
        assert.equal((await post(base, "/auth/change-code", asked, access)).status, 204);
    });
});
