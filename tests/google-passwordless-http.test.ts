import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { captureConsole } from "./support/auth-support.js";
import { RIG_PASSWORD } from "./support/account-rig.js";
import { withGoogleRig } from "./support/google-support.js";
import { allSecurity } from "./support/security-audit.js";
import type { GoogleRig } from "./support/google-support.js";

const NEW_PASSWORD = "Primera-clave-segura-1";
const EMAIL = "persona@gmail.com";

interface ErrorBody {
    error?: { details?: { field?: string; reason?: string }[] };
}

const detailOf = (body: Record<string, unknown>) => (body as ErrorBody).error?.details?.[0];

async function newCode(rig: GoogleRig, token: string, purpose: "password" | "email" | "delete_account") {
    rig.clock.advance(61);
    assert.equal((await rig.call("POST", "/auth/change-code", { purpose }, token)).status, 202);
    await rig.flush();
    return rig.lastCode();
}

void test("N95 R17: el login de una cuenta sin contraseña responde igual que una contraseña incorrecta", () =>
    withGoogleRig(async (rig) => {
        await rig.signUp();
        await rig.addAccount("con-clave@gmail.com");
        const verified = rig.app.hasher.calls.verify.length;
        const passwordless = await rig.login(EMAIL, "Cualquier-clave-1");
        const wrong = await rig.login("con-clave@gmail.com", "Cualquier-clave-1");
        const ghost = await rig.login("nadie@gmail.com", "Cualquier-clave-1");
        const shape = (reply: typeof wrong) => {
            const error = reply.body.error as Record<string, unknown>;
            return [reply.status, error.code, error.message];
        };
        assert.equal(rig.app.hasher.calls.verify.length - verified, 3);
        assert.equal(passwordless.status, 401);
        assert.deepEqual(shape(passwordless), shape(wrong));
        assert.deepEqual(shape(passwordless), shape(ghost));
    }));

void test("N95 R18, R23: sin contraseña la primera se crea solo con el código y conserva Google", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await rig.signUp();
        const before = await rig.call("GET", "/auth/methods", undefined, token);
        assert.equal(before.status, 200);
        assert.equal(before.headers.get("cache-control"), "no-store");
        assert.deepEqual(before.body, {
            hasPassword: false,
            codeRequired: true,
            google: { email: EMAIL, linkedAt: user.google?.linkedAt.toISOString() },
        });
        assert.ok(!JSON.stringify(before.body).includes("google-sub-1"));

        const missing = await rig.call("POST", "/auth/password", { newPassword: NEW_PASSWORD }, token);
        assert.equal(missing.status, 422);
        const code = await newCode(rig, token, "password");
        const changed = await rig.call(
            "POST",
            "/auth/password",
            // Se ignora si llega: la cuenta no tiene ninguna contraseña con la que compararla.
            { newPassword: NEW_PASSWORD, currentPassword: "lo-que-sea", code },
            token,
        );
        assert.equal(changed.status, 200);
        assert.equal((await rig.login(EMAIL, NEW_PASSWORD)).status, 200);
        const after = await rig.call("GET", "/auth/methods", undefined, String(changed.body.accessToken));
        assert.equal(after.body.hasPassword, true);
        assert.ok(after.body.google);
    }));

void test("N95 R18: sin contraseña se cambia el correo y se elimina la cuenta con el código", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await rig.signUp();
        const emailCode = await newCode(rig, token, "email");
        const moved = await rig.call(
            "PATCH",
            `/usuarios/${user.id}`,
            { email: "nuevo@gmail.com", code: emailCode },
            token,
        );
        assert.equal(moved.status, 200);
        assert.equal((await rig.repos.userRepository.findById(user.id))?.email.toString(), "nuevo@gmail.com");

        const other = await rig.signUp({ email: "otra@gmail.com", sub: "s-otra" });
        const noCode = await rig.call("POST", "/auth/account-deletion", {}, other.token);
        assert.equal(noCode.status, 422);
        assert.equal(detailOf(noCode.body)?.reason, "code_required");
        const code = await newCode(rig, other.token, "delete_account");
        const deleted = await rig.call("POST", "/auth/account-deletion", { code }, other.token);
        assert.equal(deleted.status, 204);
        const stored = await rig.repos.userRepository.findById(other.user.id);
        assert.equal(stored?.google, null);
        assert.equal(await rig.repos.userRepository.findByGoogleSubject("s-otra"), null);
        assert.equal((await rig.enter({ email: "otra@gmail.com", sub: "s-otra" })).outcome, "resultado=ok&nuevo=1");
    }));

void test("N95 R18: una cuenta sin contraseña con el correo sin confirmar no puede pedir códigos", () =>
    withGoogleRig(async (rig) => {
        const entry = await rig.enter({ email: "beto@empresa.test" });
        const token = await rig.accessFrom(entry.refresh);
        const reply = await rig.call("POST", "/auth/change-code", { purpose: "password" }, token);
        assert.equal(reply.status, 422);
        assert.equal(detailOf(reply.body)?.reason, "email_not_verified");
    }));

void test("N95 R19, R23: sin envío de correo lo que pedía contraseña responde email_code_unavailable", () =>
    withGoogleRig(
        async (rig) => {
            const { user, token } = await rig.signUp();
            const methods = await rig.call("GET", "/auth/methods", undefined, token);
            assert.equal(methods.body.codeRequired, false);
            const attempts = [
                rig.call("POST", "/auth/password", { newPassword: NEW_PASSWORD }, token),
                rig.call("PATCH", `/usuarios/${user.id}`, { email: "nuevo@gmail.com" }, token),
                rig.call("POST", "/auth/account-deletion", {}, token),
            ];
            for (const reply of await Promise.all(attempts)) {
                assert.equal(reply.status, 422);
                assert.deepEqual(
                    [detailOf(reply.body)?.field, detailOf(reply.body)?.reason],
                    ["code", "email_code_unavailable"],
                );
            }
            assert.equal((await rig.call("POST", "/auth/change-code", { purpose: "password" }, token)).status, 204);
            const stored = await rig.repos.userRepository.findById(user.id);
            assert.equal(stored?.passwordHash, null);
            assert.equal(stored.email.toString(), EMAIL);
            assert.equal(stored.deletedAt, null);
        },
        { changeCode: false },
    ));

void test("N95 R20: una cuenta con contraseña sigue teniendo que darla, ahora con 422", () =>
    withGoogleRig(async (rig) => {
        const user = await rig.addAccount("clave@gmail.com", { google: "s-clave" });
        const token = String((await rig.login("clave@gmail.com")).body.accessToken);
        const attempts = [
            await rig.call("POST", "/auth/change-code", { purpose: "password" }, token),
            await rig.call("POST", "/auth/password", { newPassword: NEW_PASSWORD }, token),
            await rig.call("POST", "/auth/account-deletion", {}, token),
            await rig.call("PATCH", `/usuarios/${user.id}`, { email: "nuevo@gmail.com" }, token),
        ];
        for (const reply of attempts) {
            assert.equal(reply.status, 422);
            assert.equal(detailOf(reply.body)?.reason, "current_password_required");
        }
        const asked = await rig.call(
            "POST",
            "/auth/change-code",
            { purpose: "password", currentPassword: RIG_PASSWORD },
            token,
        );
        assert.equal(asked.status, 202);
    }));

async function recover(rig: GoogleRig, email: string): Promise<void> {
    assert.equal((await rig.call("POST", "/auth/password-recovery", { email })).status, 202);
    await rig.flush();
    const token = rig.lastToken();
    const reply = await rig.call("POST", "/auth/password-recovery/confirm", { token, newPassword: NEW_PASSWORD });
    assert.equal(reply.status, 204);
    await rig.flush();
}

const unlinkedActors = async (rig: GoogleRig) =>
    (await allSecurity(rig.repos.auditLogRepository))
        .filter((record) => record.entry.action === "auth.google_unlinked")
        .map((record) => record.entry.actorId);

const unlinkMails = (rig: GoogleRig) => rig.mailer.sent.filter((message) => message.subject.includes("desvinculó"));

void test("N95 R21: restablecer desvincula Google si había contraseña o el correo estaba sin confirmar", () =>
    withGoogleRig(async (rig) => {
        const withPassword = await rig.addAccount("clave@gmail.com", { google: "s-1" });
        const unconfirmed = await rig.addAccount("sin@empresa.test", {
            verified: false,
            password: false,
            google: "s-2",
        });
        const onlyGoogle = await rig.addAccount("solo@gmail.com", { password: false, google: "s-3" });
        for (const user of [withPassword, unconfirmed, onlyGoogle]) await recover(rig, user.email.toString());

        const googleOf = async (id: string) => (await rig.repos.userRepository.findById(id))?.google?.subject ?? null;
        assert.equal(await googleOf(withPassword.id), null);
        assert.equal(await googleOf(unconfirmed.id), null);
        assert.equal(await googleOf(onlyGoogle.id), "s-3");
        assert.equal(unlinkMails(rig).length, 2);
        assert.deepEqual(await unlinkedActors(rig), [withPassword.id, unconfirmed.id]);
        assert.equal((await rig.login("solo@gmail.com", NEW_PASSWORD)).status, 200);
    }));

void test("N95 R21: el Google de quien puso el correo de otra persona no sobrevive a la recuperación", () =>
    withGoogleRig(async (rig) => {
        const attacker = { email: "atacante@gmail.com", sub: "s-atacante" };
        const victim = "victima@empresa.test";
        const { user, token } = await rig.signUp(attacker);
        const code = await newCode(rig, token, "email");
        assert.equal((await rig.call("PATCH", `/usuarios/${user.id}`, { email: victim, code }, token)).status, 200);
        await rig.flush();
        // La víctima pulsa un enlace de confirmación que no pidió y después recupera «su» cuenta.
        const invitation = rig.mailer.sent.filter((message) => message.subject.startsWith("Confirma tu correo")).at(-1);
        assert.ok(invitation);
        const confirmed = await rig.call("POST", "/auth/email-verification/confirm", {
            token: rig.tokenOf(invitation.text),
        });
        assert.equal(confirmed.status, 204);
        await recover(rig, victim);

        assert.equal((await rig.repos.userRepository.findById(user.id))?.google, null);
        assert.equal(unlinkMails(rig).length, 1);
        assert.deepEqual(await unlinkedActors(rig), [user.id]);
        assert.equal((await rig.enter(attacker)).outcome, "resultado=ok&nuevo=1");
        assert.notEqual((await rig.repos.userRepository.findByGoogleSubject("s-atacante"))?.id, user.id);
    }));

void test("N95 R10: cambiado el correo de la cuenta, el mismo Google sigue entrando en ella", () =>
    withGoogleRig(async (rig) => {
        const { user, token } = await rig.signUp();
        const code = await newCode(rig, token, "email");
        const moved = await rig.call("PATCH", `/usuarios/${user.id}`, { email: "nuevo@gmail.com", code }, token);
        assert.equal(moved.status, 200);
        const again = await rig.enter();
        assert.equal(again.outcome, "resultado=ok");
        const session = await rig.call("GET", "/auth/me", undefined, await rig.accessFrom(again.refresh));
        assert.equal(session.body.id, user.id);
    }));

void test("N95 R22: cuando un administrador elimina la cuenta, ese Google puede registrarse de nuevo", () =>
    withGoogleRig(async (rig) => {
        const { user } = await rig.signUp();
        const admin = await rig.addUser({ verified: true, role: UserRole.HOUSEHOLD_ADMIN });
        const token = String((await rig.login(admin.email.toString())).body.accessToken);
        assert.equal((await rig.call("DELETE", `/usuarios/${user.id}`, undefined, token)).status, 204);
        assert.equal((await rig.repos.userRepository.findById(user.id))?.google, null);
        assert.equal((await rig.enter()).outcome, "resultado=ok&nuevo=1");
    }));

void test("N95 R8: registrarse con Google no deja tokens, state ni secreto en los registros", () =>
    withGoogleRig(async (rig) => {
        const logs = captureConsole();
        try {
            const entry = await rig.enter();
            const secrets = [
                entry.callback.searchParams.get("code"),
                entry.callback.searchParams.get("state"),
                entry.flow.flowCookie,
                entry.refresh,
                "fake-secret",
            ];
            for (const secret of secrets) assert.ok(secret && !logs.output().includes(secret));
        } finally {
            logs.restore();
        }
    }));
