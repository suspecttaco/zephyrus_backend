import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    contracted,
    dropQueueKeys,
    prepareDatabase,
    spawnWorker,
    startRealServer,
    until,
} from "../support/e2e-flow.js";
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

const linkToken = (path: string, to: string = email): Promise<string> =>
    until(async () => {
        for (const file of (await readdir(outbox)).filter((name) => name.endsWith(".json"))) {
            const mail = JSON.parse(await readFile(join(outbox, file), "utf8")) as { to: string; text: string };
            const match = new RegExp(`${path}#token=([A-Za-z0-9_-]{43})`).exec(mail.text);
            if (mail.to === to && match) return match[1];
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

const mailedCode = (to: string): Promise<string> =>
    until(async () => {
        for (const file of (await readdir(outbox)).filter((name) => name.endsWith(".json"))) {
            const mail = JSON.parse(await readFile(join(outbox, file), "utf8")) as { to: string; text: string };
            const match = /Código: (\d{6})/.exec(mail.text);
            if (mail.to === to && match) return match[1];
        }
        return undefined;
    }, "código");

void test("E2E cuenta: cambiar contraseña y correo con el código, enviado por el worker aparte", async () => {
    const split = {
        MAIL_DRIVER: "file",
        MAIL_OUTBOX_DIR: outbox,
        APP_PUBLIC_URL: "http://localhost:4200",
        ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX: "100000",
        MAIL_DAILY_CAP: "100000",
        QUEUE_EMBEDDED_WORKER: "0",
    };
    const api = await startRealServer(split);
    const worker = spawnWorker(api.queuePrefix, split);
    const owner = `codigo-${randomUUID().slice(0, 8)}@example.test`;
    const next = `otro-${randomUUID().slice(0, 8)}@example.test`;
    const send = (method: string, path: string, body: unknown, token?: string) =>
        contracted(api.base, method, `${API}${path}`, token, body);
    try {
        const created = await send("POST", "/auth/register", { email: owner, password: PASSWORD, name: "Ana" });
        const session = created.body as { accessToken: string; user: { id: string } };
        const link = await linkToken("/verificar-correo", owner);
        assert.equal((await send("POST", "/auth/email-verification/confirm", { token: link })).status, 204);

        const ask = (purpose: string, currentPassword: string, token: string) =>
            send("POST", "/auth/change-code", { purpose, currentPassword }, token);
        assert.equal((await ask("password", PASSWORD, session.accessToken)).status, 202);
        const code = await mailedCode(owner);
        await new Promise((resolve) => setTimeout(resolve, 1100));
        const changed = await send(
            "POST",
            "/auth/password",
            { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, code },
            session.accessToken,
        );
        assert.equal(changed.status, 200);
        const access = String(changed.body.accessToken);

        // El buzón ya tiene el código anterior: sin vaciarlo se leería ese.
        for (const file of await readdir(outbox)) await rm(join(outbox, file));
        assert.equal((await ask("email", NEW_PASSWORD, access)).status, 202);
        const patch = { email: next, currentPassword: NEW_PASSWORD, code: await mailedCode(owner) };
        const moved = await send("PATCH", `/usuarios/${session.user.id}`, patch, access);
        assert.equal(moved.status, 200);
        assert.equal(moved.body.emailVerified, false);
        assert.ok(await linkToken("/verificar-correo", next));
    } finally {
        worker.child.kill("SIGTERM");
        await worker.exited;
        await api.stop();
        await dropQueueKeys(api.queuePrefix);
    }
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
