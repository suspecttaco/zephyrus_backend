import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer, until } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";

let outbox: string;
let server: RealServer;

before(async () => {
    outbox = await mkdtemp(join(tmpdir(), "outbox-"));
    await prepareDatabase();
    server = await startRealServer({
        MAIL_DRIVER: "file",
        MAIL_OUTBOX_DIR: outbox,
        APP_PUBLIC_URL: "http://localhost:4200",
        ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX: "100000",
        MAIL_DAILY_CAP: "100000",
    });
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
    await rm(outbox, { recursive: true, force: true });
});

const call = (method: string, path: string, token?: string, body?: unknown, headers?: Record<string, string>) =>
    contracted(server.base, method, `${API}${path}`, token, body, headers);

const mail = (to: string, pattern: RegExp): Promise<string> =>
    until(async () => {
        for (const file of (await readdir(outbox)).filter((name) => name.endsWith(".json"))) {
            const sent = JSON.parse(await readFile(join(outbox, file), "utf8")) as {
                to: string;
                subject: string;
                text: string;
            };
            const match = pattern.exec(`${sent.subject}\n${sent.text}`);
            if (sent.to === to && match) return match[1];
        }
        return undefined;
    }, pattern.source);

async function register(name: string) {
    const email = `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`;
    const created = await call("POST", "/auth/register", undefined, { email, password: PASSWORD, name });
    assert.equal(created.status, 201);
    const session = created.body as { accessToken: string; user: { id: string } };
    return { email, id: session.user.id, token: session.accessToken };
}

void test("E2E borrado: hogar compartido con un gasto, código del buzón y el saldo del otro intacto", async () => {
    const ana = await register("Ana");
    const beto = await register("Beto");
    const token = await mail(ana.email, /verificar-correo#token=([A-Za-z0-9_-]{43})/);
    assert.equal((await call("POST", "/auth/email-verification/confirm", undefined, { token })).status, 204);

    const house = String((await call("POST", "/grupohogares", ana.token, { name: "Casa" })).body.id);
    await joinByInvitation(
        (path, body) => call("POST", path, ana.token, body),
        (path, body) => call("POST", path, beto.token, body),
        house,
        "MEMBER",
        "",
    );
    const promoted = await call("PATCH", `/grupohogares/${house}/miembros/${beto.id}`, ana.token, {
        role: "GROUP_ADMIN",
    });
    assert.equal(promoted.status, 200);
    const categories = await call("GET", "/categoriagastos", ana.token);
    const expense = {
        groupId: house,
        categoryId: (categories.body.data as { id: string }[])[0].id,
        description: "Cena",
        amountInCents: 1_000,
        splitType: "equal",
        participants: [{ userId: ana.id }, { userId: beto.id }],
    };
    const headers = { "Idempotency-Key": "e2e-borrado-0001" };
    assert.equal((await call("POST", "/gastos/repartir", ana.token, expense, headers)).status, 201);
    const balance = async () => (await call("GET", `/grupos/${house}/balances`, beto.token)).body;
    const before = await balance();

    const request = { purpose: "delete_account", currentPassword: PASSWORD };
    assert.equal((await call("POST", "/auth/change-code", ana.token, request)).status, 202);
    const code = await mail(ana.email, /Código: (\d{6})/);
    const body = { currentPassword: PASSWORD, code };
    assert.equal((await call("POST", "/auth/account-deletion", ana.token, body)).status, 204);

    assert.equal((await call("GET", "/auth/me", ana.token)).status, 401);
    assert.deepEqual(await balance(), before);
    await mail(ana.email, /(Tu cuenta de Zaldeo se eliminó)/);
});
