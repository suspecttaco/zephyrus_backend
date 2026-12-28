import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { captureConsole } from "./support/auth-support.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { RIG_PASSWORD } from "./support/account-rig.js";
import { withGoogleRig } from "./support/google-support.js";
import { allSecurity } from "./support/security-audit.js";
import type { GoogleRig } from "./support/google-support.js";

const EMAIL = "clave@gmail.com";
const GOOGLE = { email: "otra-direccion@empresa.test", sub: "s-vinculo" };
const WRONG = "no-es-la-clave-1";

interface ErrorBody {
    error?: { details?: { field?: string; reason?: string }[] };
}

const reasonOf = (body: Record<string, unknown>) => (body as ErrorBody).error?.details?.[0]?.reason;

async function member(rig: GoogleRig, email = EMAIL) {
    const user = await rig.addAccount(email);
    const reply = await rig.login(email);
    assert.equal(reply.status, 200);
    return { user, token: String(reply.body.accessToken), refresh: String(reply.body.refreshToken) };
}

const subjectOf = async (rig: GoogleRig, id: string) =>
    (await rig.repos.userRepository.findById(id))?.google?.subject ?? null;

const actions = async (rig: GoogleRig) =>
    (await allSecurity(rig.repos.auditLogRepository))
        .map((record) => record.entry.action)
        .filter((action) => action.startsWith("auth.google_"));

const mails = (rig: GoogleRig, word: string) => rig.mailer.sent.filter((message) => message.subject.includes(word));

void test("N95 R24, R25, R27: con la contraseña se vincula un Google de otro correo, se avisa y sirve para entrar", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await member(rig);
        const flow = await rig.startLink(token);
        const [cookie] = flow.response.headers.getSetCookie();
        for (const attribute of ["HttpOnly", "SameSite=Lax", "Path=/api/v1/auth/google", "Max-Age=600"]) {
            assert.ok(cookie.includes(attribute), attribute);
        }
        assert.equal(flow.response.headers.get("cache-control"), "no-store");
        assert.equal(new URL(flow.authorizationUrl).searchParams.get("code_challenge_method"), "S256");

        const logs = captureConsole();
        try {
            const done = await rig.finishLink(flow, GOOGLE);
            assert.equal(done.outcome, "google=vinculada");
            assert.ok(done.response.headers.getSetCookie().some((line) => line.startsWith("zx_google=; ")));
            const secrets = [done.callback.searchParams.get("code"), flow.flowCookie, token, RIG_PASSWORD];
            for (const secret of secrets) assert.ok(secret && !logs.output().includes(secret));
        } finally {
            logs.restore();
        }
        assert.equal(await subjectOf(rig, user.id), GOOGLE.sub);
        assert.deepEqual(await actions(rig), ["auth.google_linked"]);
        assert.equal(mails(rig, "Vinculaste Google").length, 1);
        assert.equal(mails(rig, "Vinculaste Google")[0].to, EMAIL);
        const methods = await rig.call("GET", "/auth/methods", undefined, token);
        assert.equal((methods.body.google as { email: string }).email, GOOGLE.email);
        const entry = await rig.enter(GOOGLE);
        assert.equal(entry.outcome, "resultado=ok");
        const me = await rig.call("GET", "/auth/me", undefined, await rig.accessFrom(entry.refresh));
        assert.equal(me.body.id, user.id);
    }));

void test("N95 R24: sin sesión, sin correo confirmado, sin la contraseña o ya vinculada no se inicia nada", () =>
    withGoogleRig(async (rig) => {
        const link = (token: string | undefined, body: unknown) => rig.call("POST", "/auth/google/link", body, token);
        assert.equal((await link(undefined, { currentPassword: RIG_PASSWORD })).status, 401);

        await rig.addAccount("sin-confirmar@gmail.com", { verified: false });
        const pending = String((await rig.login("sin-confirmar@gmail.com")).body.accessToken);
        const unverified = await link(pending, { currentPassword: RIG_PASSWORD });
        assert.deepEqual([unverified.status, reasonOf(unverified.body)], [422, "email_not_verified"]);

        const { token } = await member(rig);
        assert.equal((await link(token, {})).status, 400);
        const wrong = await link(token, { currentPassword: WRONG });
        assert.deepEqual([wrong.status, reasonOf(wrong.body)], [422, "current_password_incorrect"]);
        assert.deepEqual(wrong.headers.getSetCookie(), []);

        await rig.addAccount("ya@gmail.com", { google: "s-ya" });
        const linked = String((await rig.login("ya@gmail.com")).body.accessToken);
        assert.equal((await link(linked, { currentPassword: RIG_PASSWORD })).status, 409);
        const passwordless = await rig.signUp({ email: "solo@gmail.com", sub: "s-solo" });
        assert.equal((await link(passwordless.token, { currentPassword: RIG_PASSWORD })).status, 409);

        let last = wrong;
        for (let attempt = 0; attempt < 6; attempt += 1) last = await link(token, { currentPassword: WRONG });
        assert.equal(last.status, 429);
        assert.equal((await rig.login(EMAIL)).status, 429);
    }));

void test("N95 R2: sin Google configurado vincular responde 404 y desvincular sigue disponible", async () => {
    const app = await startAuthTestApp();
    try {
        const registered = await fetch(`${app.baseURL}/api/v1/auth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: "ana@example.test", password: RIG_PASSWORD, name: "Ana" }),
        });
        const { accessToken } = (await registered.json()) as { accessToken: string };
        const post = (path: string) =>
            fetch(`${app.baseURL}/api/v1/auth/google/${path}`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
                body: JSON.stringify({ currentPassword: RIG_PASSWORD }),
            });
        assert.equal((await post("link")).status, 404);
        assert.equal((await post("unlink")).status, 204);
    } finally {
        await app.close();
    }
});

void test("N95 R25: cada fallo del retorno vuelve al perfil con su código y no vincula", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await member(rig);
        await rig.addAccount("duena@gmail.com", { google: "s-ajeno" });
        const run = async (choice: Parameters<GoogleRig["finishLink"]>[1]) =>
            (await rig.finishLink(await rig.startLink(token), choice)).outcome;

        assert.equal(await run({ sub: "s-ajeno" }), "google=google_en_uso");
        assert.equal(await run({ ...GOOGLE, verified: false }), "google=correo_no_verificado");
        assert.equal(await run({ cancel: true }), "google=cancelado");
        rig.fake.setFault("signature");
        assert.equal(await run(GOOGLE), "google=google_fallo");
        rig.fake.setFault();
        assert.equal(await subjectOf(rig, user.id), null);
        assert.equal(mails(rig, "Vinculaste Google").length, 0);
        assert.deepEqual(await actions(rig), ["auth.google_rejected", "auth.google_rejected", "auth.google_rejected"]);
    }));

void test("N95 R9, R25: el límite de retornos también alcanza a la vinculación", () =>
    withGoogleRig(
        async (rig) => {
            const { token } = await member(rig);
            const first = await rig.finishLink(await rig.startLink(token), { cancel: true });
            assert.equal(first.outcome, "google=cancelado");
            const second = await rig.finishLink(await rig.startLink(token), GOOGLE);
            assert.equal(second.outcome, "google=demasiados_intentos");
            assert.equal(rig.fake.requests.token, 0);
        },
        { rateLimitPerIp: 1 },
    ));

void test("N95 R25: un segundo retorno no cambia un vínculo ya hecho", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await member(rig);
        const first = await rig.startLink(token);
        const same = await rig.startLink(token);
        const different = await rig.startLink(token);
        assert.equal((await rig.finishLink(first, GOOGLE)).outcome, "google=vinculada");
        assert.equal((await rig.finishLink(same, GOOGLE)).outcome, "google=vinculada");
        assert.equal((await rig.finishLink(different, { sub: "s-nuevo" })).outcome, "google=cuenta_ya_vinculada");
        assert.equal(await subjectOf(rig, user.id), GOOGLE.sub);
        assert.equal(mails(rig, "Vinculaste Google").length, 1);
        assert.deepEqual(await actions(rig), ["auth.google_linked", "auth.google_rejected"]);
    }));

const revocations: [string, (rig: GoogleRig, session: Awaited<ReturnType<typeof member>>) => Promise<void>][] = [
    [
        "se cerró la sesión",
        async (rig, { token }) => {
            assert.equal((await rig.call("POST", "/auth/logout", {}, token)).status, 204);
        },
    ],
    [
        // La lista negra solo recibe el access token nuevo: el que inició el flujo se detecta por su sesión.
        "se renovó y después se revocó la familia",
        async (rig, { refresh }) => {
            const renewed = await rig.call("POST", "/auth/refresh-token", { refreshToken: refresh });
            assert.equal(renewed.status, 200);
            const body = { refreshToken: renewed.body.refreshToken };
            assert.equal((await rig.call("POST", "/auth/refresh-token/revoke", body)).status, 204);
        },
    ],
    [
        "cambió la contraseña",
        async (rig, { token }) => {
            rig.clock.advance(61);
            const asked = await rig.call(
                "POST",
                "/auth/change-code",
                { purpose: "password", currentPassword: RIG_PASSWORD },
                token,
            );
            assert.equal(asked.status, 202);
            await rig.flush();
            const body = { currentPassword: RIG_PASSWORD, newPassword: "Otra-clave-segura-2", code: rig.lastCode() };
            assert.equal((await rig.call("POST", "/auth/password", body, token)).status, 200);
        },
    ],
    [
        "se eliminó la cuenta",
        async (rig, { user }) => {
            const admin = await rig.addUser({ verified: true, role: UserRole.HOUSEHOLD_ADMIN });
            const adminToken = String((await rig.login(admin.email.toString())).body.accessToken);
            assert.equal((await rig.call("DELETE", `/usuarios/${user.id}`, undefined, adminToken)).status, 204);
        },
    ],
];

for (const [name, revoke] of revocations) {
    void test(`N95 R25: si ${name} entre el inicio y el retorno, responde sesion_no_valida`, () =>
        withGoogleRig(async (rig) => {
            const session = await member(rig);
            const flow = await rig.startLink(session.token);
            await revoke(rig, session);
            assert.equal((await rig.finishLink(flow, GOOGLE)).outcome, "google=sesion_no_valida");
            assert.equal(await rig.repos.userRepository.findByGoogleSubject(GOOGLE.sub), null);
        }));
}

void test("N95 R26, R27: desvincular pide la contraseña, avisa, audita y deja de abrir esa cuenta", () =>
    withGoogleRig(async (rig) => {
        const user = await rig.addAccount(EMAIL, { google: GOOGLE.sub });
        const token = String((await rig.login(EMAIL)).body.accessToken);
        const unlink = (body: unknown) => rig.call("POST", "/auth/google/unlink", body, token);
        assert.equal((await rig.call("POST", "/auth/google/unlink", {})).status, 401);
        const missing = await unlink({});
        assert.deepEqual([missing.status, reasonOf(missing.body)], [422, "current_password_required"]);
        const wrong = await unlink({ currentPassword: WRONG });
        assert.deepEqual([wrong.status, reasonOf(wrong.body)], [422, "current_password_incorrect"]);
        assert.equal(await subjectOf(rig, user.id), GOOGLE.sub);

        assert.equal((await unlink({ currentPassword: RIG_PASSWORD })).status, 204);
        await rig.flush();
        assert.equal(await subjectOf(rig, user.id), null);
        assert.equal(mails(rig, "desvinculó").length, 1);
        assert.deepEqual(await actions(rig), ["auth.google_unlinked"]);
        assert.equal((await rig.call("GET", "/auth/me", undefined, token)).status, 200);

        assert.equal((await unlink({})).status, 204);
        await rig.flush();
        assert.equal(mails(rig, "desvinculó").length, 1);
        assert.deepEqual(await actions(rig), ["auth.google_unlinked"]);
        assert.equal((await rig.enter(GOOGLE)).outcome, "resultado=ok&nuevo=1");
    }));

void test("N95 R26: una cuenta sin contraseña no puede quedarse sin forma de entrar", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await rig.signUp();
        const reply = await rig.call("POST", "/auth/google/unlink", {}, token);
        assert.equal(reply.status, 422);
        assert.deepEqual((reply.body as ErrorBody).error?.details?.[0], {
            field: "currentPassword",
            reason: "password_required_to_unlink",
            message: "Create a password before unlinking Google.",
        });
        assert.equal(await subjectOf(rig, user.id), "google-sub-1");
    }));
