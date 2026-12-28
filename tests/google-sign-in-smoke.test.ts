import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeGoogle } from "../scripts/fake-google/server.js";
import {
    APP_URL,
    consent,
    cookieNamed,
    googleEnv,
    outcomeOf,
    returnFromGoogle,
    startGoogleFlow,
} from "./support/google-support.js";
import { spawnTs } from "./support/process-helpers.js";

const PASSWORD = "Clave-de-humo-segura-1";
const EMAIL = "humo@gmail.com";

const outbox = await mkdtemp(join(tmpdir(), "zx-google-smoke-"));
const fake = await startFakeGoogle();
const server = spawnTs("src/server.ts", [], {
    ...(googleEnv(fake.issuer) as Record<string, string>),
    PORT: "0",
    PERSISTENCE_DRIVER: "memory",
    JWT_SECRET: "smoke-jwt-secret-0123456789-abcdefghijklmnop",
    PASSWORD_HASH_COST: "12",
    MAIL_DRIVER: "file",
    MAIL_OUTBOX_DIR: outbox,
});

after(async () => {
    server.child.kill("SIGTERM");
    await server.exited;
    await fake.close();
    await rm(outbox, { recursive: true, force: true });
});

// El correo sale por la cola: se espera el archivo en lugar de suponer que ya está.
async function codeSentTo(email: string, subject: string): Promise<string> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
        for (const file of (await readdir(outbox)).filter((name) => name.endsWith(".json"))) {
            const mail = JSON.parse(await readFile(join(outbox, file), "utf8")) as Record<string, string>;
            const code = /Código: (\d{6})/.exec(mail.text);
            if (mail.to === email && mail.subject.includes(subject) && code) return code[1];
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`no llegó el correo «${subject}»`);
}

void test("N95 R10, R11, R22, R24: alta, reentrada, renovación, vinculación y borrado con el servidor real", async () => {
    const port = (await server.waitForOutput(/"server_started".*?"port":(\d+)/))[1];
    const baseURL = `http://127.0.0.1:${port}`;

    const api = async (method: string, path: string, body?: unknown, token?: string, cookie?: string) => {
        const response = await fetch(`${baseURL}/api/v1${path}`, {
            method,
            headers: {
                ...(body === undefined ? {} : { "content-type": "application/json" }),
                ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
                ...(cookie === undefined ? {} : { cookie }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, response, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
    };

    const enter = async () => {
        const flow = await startGoogleFlow(baseURL);
        const callback = await consent(flow.authorizationUrl, { email: EMAIL, sub: "s-humo" });
        assert.equal(callback.origin, APP_URL);
        const response = await returnFromGoogle(baseURL, callback, flow.flowCookie);
        return { outcome: outcomeOf(response), refresh: cookieNamed(response, "zx_refresh") };
    };

    const renew = async (refresh: string | undefined) => {
        assert.ok(refresh);
        const reply = await api("POST", "/auth/refresh-token", {}, undefined, `zx_refresh=${refresh}`);
        assert.equal(reply.status, 200);
        const user = reply.body.user as { id: string; email: string };
        return { token: String(reply.body.accessToken), user, refresh: cookieNamed(reply.response, "zx_refresh") };
    };

    assert.deepEqual((await api("GET", "/auth/providers")).body, { google: true });

    const signUp = await enter();
    assert.equal(signUp.outcome, "resultado=ok&nuevo=1");
    const first = await renew(signUp.refresh);
    assert.equal(first.user.email, EMAIL);

    const again = await enter();
    assert.equal(again.outcome, "resultado=ok");
    const second = await renew(again.refresh);
    assert.equal(second.user.id, first.user.id);
    assert.ok((await renew(second.refresh)).token);

    assert.equal((await api("POST", "/auth/change-code", { purpose: "password" }, first.token)).status, 202);
    const passwordCode = await codeSentTo(EMAIL, "cambiar la contraseña");
    const changed = await api("POST", "/auth/password", { newPassword: PASSWORD, code: passwordCode }, first.token);
    assert.equal(changed.status, 200);
    const token = String(changed.body.accessToken);

    assert.equal((await api("POST", "/auth/google/unlink", { currentPassword: PASSWORD }, token)).status, 204);
    const start = await api("POST", "/auth/google/link", { currentPassword: PASSWORD }, token);
    assert.equal(start.status, 200);
    const flowCookie = cookieNamed(start.response, "zx_google");
    const callback = await consent(String(start.body.authorizationUrl), { email: "otro@empresa.test", sub: "s-dos" });
    const linked = await returnFromGoogle(baseURL, callback, flowCookie);
    assert.equal(outcomeOf(linked, "/perfil"), "google=vinculada");
    const methods = await api("GET", "/auth/methods", undefined, token);
    assert.equal((methods.body.google as { email: string }).email, "otro@empresa.test");

    assert.equal(
        (await api("POST", "/auth/change-code", { purpose: "delete_account", currentPassword: PASSWORD }, token))
            .status,
        202,
    );
    const deletionCode = await codeSentTo(EMAIL, "eliminar");
    const deletion = { currentPassword: PASSWORD, code: deletionCode };
    assert.equal((await api("POST", "/auth/account-deletion", deletion, token)).status, 204);
    assert.equal((await enter()).outcome, "resultado=ok&nuevo=1");
    assert.doesNotMatch(server.output() + server.errorOutput(), /fake-secret|s-humo|zx_google/);
});
