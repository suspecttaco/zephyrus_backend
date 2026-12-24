import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer, until } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const NEW_PASSWORD = "Otra-clave-segura-2";
const email = `ana-${randomUUID().slice(0, 8)}@example.test`;

let outbox: string;
let server: RealServer;
let access = "";

before(async () => {
    outbox = await mkdtemp(join(tmpdir(), "outbox-"));
    await prepareDatabase();
    server = await startRealServer({
        MAIL_DRIVER: "file",
        MAIL_OUTBOX_DIR: outbox,
        APP_PUBLIC_URL: "http://localhost:4200",
        // Los contadores por IP y el diario viven en Redis y los comparten todas las pruebas de la misma máquina.
        ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX: "100000",
        MAIL_DAILY_CAP: "100000",
    });
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
    await rm(outbox, { recursive: true, force: true });
});

const post = (path: string, body: unknown, token?: string) =>
    contracted(server.base, "POST", `${API}${path}`, token, body);

const linkToken = (path: string): Promise<string> =>
    until(async () => {
        for (const file of (await readdir(outbox)).filter((name) => name.endsWith(".json"))) {
            const mail = JSON.parse(await readFile(join(outbox, file), "utf8")) as { to: string; text: string };
            const match = new RegExp(`${path}#token=([A-Za-z0-9_-]{43})`).exec(mail.text);
            if (mail.to === email && match) return match[1];
        }
        return undefined;
    }, path);

void test("E2E cuenta: registrar, verificar, recuperar y la sesión anterior queda en 401", async () => {
    const created = await post("/auth/register", { email, password: PASSWORD, name: "Ana" });
    assert.equal(created.status, 201);
    access = String(created.body.accessToken);

    const confirmed = await post("/auth/email-verification/confirm", { token: await linkToken("/verificar-correo") });
    assert.equal(confirmed.status, 204);
    const me = await contracted(server.base, "GET", `${API}/auth/me`, access);
    assert.equal(me.body.emailVerified, true);

    assert.equal((await post("/auth/password-recovery", { email })).status, 202);
    const token = await linkToken("/restablecer-contrasena");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal((await post("/auth/password-recovery/confirm", { token, newPassword: NEW_PASSWORD })).status, 204);
    assert.equal((await contracted(server.base, "GET", `${API}/auth/me`, access)).status, 401);
    assert.equal((await post("/auth/login", { email, password: NEW_PASSWORD })).status, 200);
});

void test("E2E cuenta: con MAIL_DRIVER=none el registro sigue devolviendo sesión y no escribe correos", async () => {
    const before = (await readdir(outbox)).length;
    const silent = await startRealServer({ MAIL_DRIVER: "none", MAIL_OUTBOX_DIR: outbox });
    try {
        const body = { email: `sin-correo-${randomUUID().slice(0, 8)}@example.test`, password: PASSWORD, name: "Ana" };
        const created = await contracted(silent.base, "POST", `${API}/auth/register`, undefined, body);
        assert.equal(created.status, 201);
        assert.ok(created.body.accessToken);
    } finally {
        await silent.stop();
        await dropQueueKeys(silent.queuePrefix);
    }
    assert.equal((await readdir(outbox)).length, before);
});
