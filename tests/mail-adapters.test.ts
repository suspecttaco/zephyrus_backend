import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { MailRejectedError, MailUnavailableError } from "../src/application/mailer.js";
import type { MailMessage, Mailer } from "../src/application/mailer.js";
import { buildAuthorizationUrl } from "../src/infrastructure/mail/authorization-url.js";
import { createMailer } from "../src/infrastructure/mail/create-mailer.js";
import { GMAIL_SEND_URL, GOOGLE_TOKEN_URL, GmailMailer, buildMime } from "../src/infrastructure/mail/gmail-mailer.js";
import { ConsoleMailer } from "../src/infrastructure/mail/local-mailers.js";
import { loadMailConfig } from "../src/infrastructure/mail/mail-config.js";
import { createMailMonitor } from "../src/infrastructure/mail/mail-monitor.js";
import { composeAccountEmail } from "../src/infrastructure/mail/templates.js";
import { captureConsole } from "./support/auth-support.js";

const GMAIL_ENV = {
    MAIL_DRIVER: "gmail",
    APP_PUBLIC_URL: "https://app.example.org/",
    GMAIL_CLIENT_ID: "cliente",
    GMAIL_CLIENT_SECRET: "secreto-cliente",
    GMAIL_REFRESH_TOKEN: "token-de-refresco",
    MAIL_FROM_ADDRESS: "zephyrus@gmail.com",
};

const MESSAGE: MailMessage = { to: "ana@dominio.org", subject: "Asunto ñ", text: "hola", html: "<p>hola</p>" };

interface Call {
    url: string;
    body: string;
}

function google(replies: { token?: Response[]; send?: (Response | Error)[] }) {
    const calls: Call[] = [];
    const tokens = replies.token ?? [];
    const sends = replies.send ?? [];
    const fake = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const href = url instanceof Request ? url.url : String(url);
        calls.push({ url: href, body: typeof init?.body === "string" ? init.body : "" });
        if (href === GOOGLE_TOKEN_URL) {
            return Promise.resolve(tokens.shift() ?? Response.json({ access_token: "acceso", expires_in: 3600 }));
        }
        const reply = sends.shift() ?? Response.json({ id: "1" });
        return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    };
    const config = loadMailConfig(GMAIL_ENV).gmail;
    assert.ok(config);
    return { calls, mailer: new GmailMailer(config, { fetch: fake }) };
}

const sendCalls = (calls: Call[]) => calls.filter((call) => call.url === GMAIL_SEND_URL);

void test("R21, R28: el defecto es none y no exige ninguna variable", async () => {
    const config = loadMailConfig({});
    assert.equal(config.driver, "none");
    assert.equal(config.dailyCap, 300);
    assert.deepEqual(config.rateLimit, { maxPerAccount: 3, maxPerIp: 10 });
    const mailer = createMailer(config);
    assert.equal(mailer.driver, "none");
    await mailer.send(MESSAGE);
});

void test("R22: en producción console y file abortan, y gmail exige configuración completa y https", () => {
    const production = { NODE_ENV: "production" };
    for (const driver of ["console", "file"]) {
        assert.throws(
            () => loadMailConfig({ ...production, MAIL_DRIVER: driver, APP_PUBLIC_URL: "https://a.org" }),
            /MAIL_DRIVER/,
        );
    }
    for (const name of Object.keys(GMAIL_ENV).filter((key) => key !== "MAIL_DRIVER")) {
        assert.throws(() => loadMailConfig({ ...production, ...GMAIL_ENV, [name]: "" }), new RegExp(name));
    }
    assert.throws(
        () => loadMailConfig({ ...production, ...GMAIL_ENV, APP_PUBLIC_URL: "http://app.example.org" }),
        /https/,
    );
    assert.equal(loadMailConfig({ ...production, ...GMAIL_ENV }).publicUrl, "https://app.example.org");
    assert.throws(() => loadMailConfig({ MAIL_DRIVER: "smtp" }), /MAIL_DRIVER/);
    assert.throws(
        () => loadMailConfig({ MAIL_DRIVER: "file", APP_PUBLIC_URL: "http://localhost:4200" }),
        /MAIL_OUTBOX_DIR/,
    );
});

void test("R21: file deja un JSON por correo y console escribe el enlace", async () => {
    const directory = await mkdtemp(join(tmpdir(), "outbox-"));
    try {
        const config = loadMailConfig({
            MAIL_DRIVER: "file",
            MAIL_OUTBOX_DIR: directory,
            APP_PUBLIC_URL: "http://localhost:4200",
        });
        await createMailer(config).send(MESSAGE);
        const files = await readdir(directory);
        assert.equal(files.length, 1);
        assert.deepEqual(JSON.parse(await readFile(join(directory, files[0]), "utf8")), MESSAGE);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
    let written = "";
    await new ConsoleMailer((chunk) => (written += chunk)).send({ ...MESSAGE, text: "enlace #token=abc" });
    assert.match(written, /#token=abc/);
});

void test("R20: las plantillas solo llevan texto fijo y el enlace con el token en el fragmento", () => {
    const link = "https://app.example.org/verificar-correo#token=abc";
    const mail = composeAccountEmail("verify_email", { link, code: null });
    assert.ok(mail.text.includes(link));
    assert.ok(mail.html.includes("#token&#") || mail.html.includes(link));
    const notice = composeAccountEmail("password_changed", { link: null, code: null });
    assert.doesNotMatch(notice.html, /href=/);
});

void test("R23: envía por HTTPS con el token de acceso y un MIME codificado", async () => {
    const { calls, mailer } = google({});
    await mailer.send(MESSAGE);
    await mailer.send(MESSAGE);
    assert.equal(calls.filter((call) => call.url === GOOGLE_TOKEN_URL).length, 1);
    assert.ok(calls.every((call) => call.url.startsWith("https://")));
    const { raw } = JSON.parse(sendCalls(calls)[0].body) as { raw: string };
    const mime = Buffer.from(raw, "base64url").toString("utf8");
    assert.match(mime, /^To: ana@dominio\.org$/m);
    assert.match(mime, /^Subject: =\?UTF-8\?B\?/m);
    assert.ok(mime.includes(Buffer.from("hola").toString("base64")));
});

void test("R23: no admite saltos de línea en las cabeceras ni envía a dominios reservados", async () => {
    assert.throws(
        () => buildMime({ fromAddress: "a@b.org", fromName: "Z" }, { ...MESSAGE, to: "a@b.org\r\nBcc: x@y.org" }),
        MailRejectedError,
    );
    const { calls, mailer } = google({});
    for (const to of ["a@x.test", "a@x.example", "a@x.invalid", "a@example.com", "a@mail.example.org"]) {
        await mailer.send({ ...MESSAGE, to });
    }
    assert.equal(calls.length, 0);
});

void test("R23: un 401 renueva el token y reintenta una sola vez", async () => {
    const { calls, mailer } = google({ send: [new Response("", { status: 401 })] });
    await mailer.send(MESSAGE);
    assert.equal(sendCalls(calls).length, 2);
    assert.equal(calls.filter((call) => call.url === GOOGLE_TOKEN_URL).length, 2);
});

void test("R24: red, 429, 5xx y 403 por cuota son reintentables; otro 4xx no", async () => {
    const retryable = [
        new Error("ECONNRESET"),
        new Response("", { status: 429 }),
        new Response("", { status: 503 }),
        new Response('{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}', { status: 403 }),
    ];
    for (const reply of retryable) {
        await assert.rejects(google({ send: [reply] }).mailer.send(MESSAGE), MailUnavailableError);
    }
    for (const status of [400, 403]) {
        const reply = new Response("", { status });
        await assert.rejects(google({ send: [reply] }).mailer.send(MESSAGE), MailRejectedError);
    }
});

void test("R25: invalid_grant no se reintenta y se registra sin secretos", async () => {
    const logs = captureConsole();
    try {
        const reply = Response.json({ error: "invalid_grant", error_description: "revoked" }, { status: 400 });
        await assert.rejects(google({ token: [reply] }).mailer.verify(), MailRejectedError);
        const output = logs.output();
        assert.match(output, /mail_auth_failed/);
        assert.match(output, /invalid_grant/);
        assert.doesNotMatch(output, /secreto-cliente|token-de-refresco/);
    } finally {
        logs.restore();
    }
});

void test("R25: el monitor comprueba al arrancar y en cada intervalo, sin propagar el fallo", async () => {
    let checks = 0;
    const count = (): number => checks;
    const mailer: Mailer = {
        driver: "gmail",
        send: () => Promise.resolve(),
        verify: () => {
            checks += 1;
            return Promise.reject(new Error("revocado"));
        },
    };
    const monitor = createMailMonitor(mailer, 5);
    monitor.start();
    assert.equal(count(), 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await monitor.stop();
    assert.ok(count() > 1);
});

void test("R23: la autorización pide solo el permiso gmail.send", () => {
    const url = new URL(
        buildAuthorizationUrl({
            clientId: "cliente",
            redirectUri: "http://127.0.0.1:1",
            state: "s",
            codeChallenge: "c",
        }),
    );
    assert.deepEqual(url.searchParams.getAll("scope"), ["https://www.googleapis.com/auth/gmail.send"]);
    assert.equal(url.protocol, "https:");
});

void test("R25: sin intervalo explícito la comprobación se repite cada 24 horas", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let checks = 0;
    const count = (): number => checks;
    const monitor = createMailMonitor({
        driver: "gmail",
        send: () => Promise.resolve(),
        verify: () => {
            checks += 1;
            return Promise.resolve();
        },
    });
    monitor.start();
    t.mock.timers.tick(86_399_999);
    assert.equal(count(), 1);
    t.mock.timers.tick(1);
    assert.equal(count(), 2);
    await monitor.stop();
});
