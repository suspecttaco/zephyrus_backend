import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { RIG_PASSWORD, startAccountRig } from "./support/account-rig.js";
import type { AccountRig } from "./support/account-rig.js";
import { connectExpectingRejection } from "./support/realtime-client.js";
import { withRealtimeWorld } from "./support/realtime-world.js";
import { allSecurity } from "./support/security-audit.js";

const NEW_PASSWORD = "Otra-clave-segura-2";
const EMAIL = "ana@example.test";

async function withRig(body: (rig: AccountRig) => Promise<void>): Promise<void> {
    const rig = await startAccountRig();
    try {
        await body(rig);
    } finally {
        await rig.close();
    }
}

const reasonOf = (body: Record<string, unknown>): string | undefined =>
    (body.error as { details?: { reason?: string }[] }).details?.[0]?.reason;

const auditedActions = async (rig: AccountRig): Promise<string[]> =>
    (await allSecurity(rig.repos.auditLogRepository)).map((record) => record.entry.action);

async function recoveryToken(rig: AccountRig, email: string): Promise<string> {
    rig.clock.advance(61);
    assert.equal((await rig.call("POST", "/auth/password-recovery", { email })).status, 202);
    await rig.flush();
    return rig.lastToken();
}

const reset = (rig: AccountRig, token: string, newPassword: string = NEW_PASSWORD) =>
    rig.call("POST", "/auth/password-recovery/confirm", { token, newPassword });

void test("R1, R2, R5: el alta nace sin verificar, envía el correo y puede usar la API", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        assert.equal(session.user.emailVerified, false);
        assert.equal(rig.mailer.sent.length, 1);
        assert.equal(rig.mailer.sent[0].to, EMAIL);
        assert.doesNotMatch(rig.mailer.sent[0].text + rig.mailer.sent[0].html, /Ana/);
        assert.equal((await rig.call("GET", "/auth/me", undefined, session.access)).body.emailVerified, false);
        assert.equal((await rig.call("GET", "/cuentas", undefined, session.access)).status, 200);
    }));

void test("R2: el alta por un administrador también envía la verificación", () =>
    withRig(async (rig) => {
        const admin = await rig.addUser({ role: UserRole.SYSTEM_ADMIN, verified: true });
        const token = String((await rig.login(admin.email.toString())).body.accessToken);
        const body = { email: "nuevo@example.test", password: RIG_PASSWORD, name: "Nuevo" };
        const created = await rig.call("POST", "/usuarios", body, token);
        assert.equal(created.status, 201);
        assert.equal(created.body.emailVerified, false);
        await rig.flush();
        assert.deepEqual(
            rig.mailer.sent.map((mail) => mail.to),
            ["nuevo@example.test"],
        );
    }));

void test("R2, R16: superado el límite por IP el registro responde igual y solo omite el envío", () =>
    withRig(async (rig) => {
        for (let index = 0; index < 12; index += 1) await rig.register(`p${String(index)}@example.test`);
        assert.equal(rig.mailer.sent.length, 10);
        assert.ok((await auditedActions(rig)).includes("auth.account_email_throttled"));
    }));

void test("R3, R16: el reenvío responde 202, se limita con Retry-After y verificado no envía", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const resend = () => rig.call("POST", "/auth/email-verification", {}, session.access);
        const limited = await resend();
        assert.equal(limited.status, 429);
        assert.equal(limited.headers.get("retry-after"), "60");
        rig.clock.advance(61);
        assert.equal((await resend()).status, 202);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 2);
        rig.clock.advance(61);
        assert.equal((await resend()).status, 202);
        rig.clock.advance(61);
        assert.equal((await resend()).status, 429);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 3);
        await rig.call("POST", "/auth/email-verification/confirm", { token: rig.lastToken() });
        assert.equal((await resend()).status, 202);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 3);
        assert.equal((await rig.call("POST", "/auth/email-verification", {})).status, 401);
    }));

void test("R4: confirmar verifica, y repetir el mismo enlace sigue dando 204", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const token = rig.lastToken();
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const reply = await rig.call("POST", "/auth/email-verification/confirm", { token });
            assert.equal(reply.status, 204);
        }
        assert.equal((await rig.call("GET", "/auth/me", undefined, session.access)).body.emailVerified, true);
        assert.equal((await auditedActions(rig)).filter((action) => action === "auth.email_verified").length, 1);
    }));

void test("R8, R10, R17: token inexistente, cruzado o caducado dan el mismo 422 y se limitan por IP", () =>
    withRig(async (rig) => {
        await rig.register(EMAIL);
        const verification = rig.lastToken();
        const crossed = await reset(rig, verification);
        assert.equal(crossed.status, 422);
        assert.equal(reasonOf(crossed.body), "token_invalid_or_expired");
        rig.clock.advance(24 * 3600);
        const expired = await rig.call("POST", "/auth/email-verification/confirm", { token: verification });
        assert.equal(expired.status, 422);
        assert.equal(reasonOf(expired.body), "token_invalid_or_expired");
        for (let index = 0; index < 10; index += 1) {
            await rig.call("POST", "/auth/email-verification/confirm", { token: `falso-${String(index)}` });
        }
        const limited = await rig.call("POST", "/auth/email-verification/confirm", { token: "falso" });
        assert.equal(limited.status, 429);
        assert.ok(limited.headers.get("retry-after"));
        assert.ok((await auditedActions(rig)).includes("auth.account_token_rejected"));
    }));

void test("R6, R16: la solicitud de recuperación es idéntica exista o no la cuenta y no envía dentro de ella", () =>
    withRig(async (rig) => {
        await rig.addUser({ email: EMAIL });
        const ask = async (email: string) => {
            const reply = await rig.call("POST", "/auth/password-recovery", { email });
            const headers = Object.fromEntries(
                [...reply.headers].filter(([name]) => !["date", "x-request-id", "retry-after"].includes(name)),
            );
            return { status: reply.status, body: reply.body, headers };
        };
        let dispatched = 0;
        const original = rig.queue.enqueue.bind(rig.queue);
        rig.queue.enqueue = (name, data, options) => {
            dispatched += 1;
            assert.doesNotMatch(JSON.stringify(data), /@/);
            return original(name, data, options);
        };
        const known = await ask(EMAIL);
        const unknown = await ask("nadie@example.test");
        assert.equal(known.status, 202);
        assert.deepEqual(unknown, known);
        assert.equal(dispatched, 2);
        await rig.flush();
        assert.deepEqual(
            rig.mailer.sent.map((mail) => mail.to),
            [EMAIL],
        );
        assert.deepEqual(await ask("nadie@example.test"), await ask(EMAIL));
        assert.equal((await ask(EMAIL)).status, 429);
        assert.equal((await rig.call("POST", "/auth/password-recovery", { email: "mal" })).status, 400);
    }));

void test("R7, R8, R12, R13: restablecer cambia la clave, verifica, cierra sesiones y avisa", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const first = await recoveryToken(rig, EMAIL);
        const second = await recoveryToken(rig, EMAIL);
        const invalid = await reset(rig, second, "corta");
        assert.equal(invalid.status, 400);
        rig.clock.advance(2);
        for (let index = 0; index < 5; index += 1) await rig.login(EMAIL, "mala-clave-1");
        assert.equal((await rig.login(EMAIL)).status, 429);
        const done = await reset(rig, second);
        assert.equal(done.status, 204);
        assert.deepEqual(done.headers.getSetCookie(), []);
        await rig.flush();
        assert.match(rig.mailer.sent[rig.mailer.sent.length - 1].subject, /contraseña de Zaldeo cambió/);
        assert.equal((await reset(rig, second)).status, 422);
        assert.equal((await reset(rig, first)).status, 422);
        assert.equal((await rig.call("GET", "/auth/me", undefined, session.access)).status, 401);
        const refreshed = await rig.call("POST", "/auth/refresh-token", { refreshToken: session.refresh });
        assert.equal(refreshed.status, 401);
        assert.equal((await rig.login(EMAIL)).status, 401);
        const login = await rig.login(EMAIL, NEW_PASSWORD);
        assert.equal(login.status, 200);
        assert.equal((login.body.user as { emailVerified: boolean }).emailVerified, true);
        const actions = await auditedActions(rig);
        assert.ok(actions.includes("auth.password_reset_requested"));
        assert.ok(actions.includes("auth.password_reset_completed"));
        const audit = JSON.stringify(await allSecurity(rig.repos.auditLogRepository));
        assert.ok(!audit.includes(second) && !audit.includes(EMAIL) && !audit.includes(NEW_PASSWORD));
    }));

void test("R8, R10: el enlace de recuperación caduca a los 30 minutos y muere si cambia el correo", () =>
    withRig(async (rig) => {
        const user = await rig.addUser({ email: EMAIL });
        const expired = await recoveryToken(rig, EMAIL);
        rig.clock.advance(30 * 60);
        assert.equal((await reset(rig, expired)).status, 422);
        const stale = await recoveryToken(rig, EMAIL);
        await rig.repos.userRepository.save(user.withProfile({ email: "otra@example.test" }));
        assert.equal(reasonOf((await reset(rig, stale)).body), "token_invalid_or_expired");
    }));

void test("R11, R12, R13: cambiar la contraseña devuelve sesión nueva y revoca las anteriores", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const pending = await recoveryToken(rig, EMAIL);
        const change = (currentPassword: string, token: string = session.access) =>
            rig.call("POST", "/auth/password", { currentPassword, newPassword: NEW_PASSWORD }, token);
        const wrong = await change("No-es-la-clave-1");
        assert.equal(wrong.status, 422);
        assert.equal(reasonOf(wrong.body), "current_password_incorrect");
        rig.clock.advance(2);
        const changed = await change(RIG_PASSWORD);
        assert.equal(changed.status, 200);
        const access = String(changed.body.accessToken);
        assert.equal((await rig.call("GET", "/auth/me", undefined, access)).status, 200);
        assert.equal((await rig.call("GET", "/auth/me", undefined, session.access)).status, 401);
        const refreshed = await rig.call("POST", "/auth/refresh-token", { refreshToken: session.refresh });
        assert.equal(refreshed.status, 401);
        assert.equal((await reset(rig, pending)).status, 422);
        await rig.flush();
        assert.match(rig.mailer.sent[rig.mailer.sent.length - 1].subject, /cambió/);
        const actions = await auditedActions(rig);
        assert.ok(actions.includes("auth.password_change_failed"));
        assert.ok(actions.includes("auth.password_changed"));
    }));

void test("R11: la clave actual mala cuenta en el freno de login y acaba en 429", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const attempt = () =>
            rig.call(
                "POST",
                "/auth/password",
                { currentPassword: "No-es-la-clave-1", newPassword: NEW_PASSWORD },
                session.access,
            );
        for (let index = 0; index < 5; index += 1) assert.equal((await attempt()).status, 422);
        assert.equal((await attempt()).status, 429);
    }));

void test("R12: un token anterior al cambio se rechaza aunque no esté en la lista negra", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const user = await rig.repos.userRepository.findById(session.user.id);
        assert.ok(user);
        rig.clock.advance(2);
        await rig.repos.userRepository.save(user.withNewPassword(user.passwordHash ?? "", rig.clock.now()));
        assert.equal((await rig.call("GET", "/auth/me", undefined, session.access)).status, 401);
    }));

void test("R14, R15: cambiar el correo propio verificado exige la clave, avisa al anterior y pide verificar", () =>
    withRig(async (rig) => {
        const user = await rig.addUser({ email: EMAIL, verified: true });
        const token = String((await rig.login(EMAIL)).body.accessToken);
        const patch = (body: unknown) => rig.call("PATCH", `/usuarios/${user.id}`, body, token);
        const missing = await patch({ email: "nueva@example.test" });
        assert.equal(missing.status, 422);
        assert.equal(reasonOf(missing.body), "current_password_required");
        const wrong = await patch({ email: "nueva@example.test", currentPassword: "No-es-la-clave-1" });
        assert.equal(reasonOf(wrong.body), "current_password_incorrect");
        assert.equal((await patch({ email: EMAIL, name: "Igual" })).body.emailVerified, true);
        assert.equal((await patch({ currentPassword: RIG_PASSWORD })).status, 400);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 0);
        const pending = await recoveryToken(rig, EMAIL);
        rig.mailer.sent.length = 0;
        const changed = await patch({ email: "nueva@example.test", currentPassword: RIG_PASSWORD });
        assert.equal(changed.status, 200);
        assert.equal(changed.body.emailVerified, false);
        assert.ok((await rig.storedToken(pending))?.usedAt);
        await rig.flush();
        assert.deepEqual(rig.mailer.sent.map((mail) => mail.to).sort(), [EMAIL, "nueva@example.test"]);
    }));

void test("R15: sin verificar no se pide la clave, y el administrador no puede cambiar el correo ajeno", () =>
    withRig(async (rig) => {
        const own = await rig.addUser({ email: EMAIL });
        const ownToken = String((await rig.login(EMAIL)).body.accessToken);
        const first = await rig.call("PATCH", `/usuarios/${own.id}`, { email: "a2@example.test" }, ownToken);
        assert.equal(first.status, 200);
        const admin = await rig.addUser({ role: UserRole.SYSTEM_ADMIN });
        const adminToken = String((await rig.login(admin.email.toString())).body.accessToken);
        const other = await rig.addUser({ verified: true });
        const edited = await rig.call("PATCH", `/usuarios/${other.id}`, { email: "a3@example.test" }, adminToken);
        assert.equal(edited.status, 403);
        assert.equal((await rig.repos.userRepository.findById(other.id))?.email.toString(), other.email.toString());
    }));

void test("R12: un login en vuelo con la contraseña antigua no obtiene sesión si el restablecimiento se confirma", () =>
    withRig(async (rig) => {
        await rig.register(EMAIL);
        const token = await recoveryToken(rig, EMAIL);
        const users = rig.repos.userRepository;
        const original = users.findByEmail.bind(users);
        let resetStatus = 0;
        users.findByEmail = async (email) => {
            const stale = await original(email);
            users.findByEmail = original;
            rig.clock.advance(2);
            resetStatus = (await reset(rig, token)).status;
            return stale;
        };
        const login = await rig.login(EMAIL);
        assert.equal(resetStatus, 204);
        assert.equal(login.status, 401);
        assert.equal(login.body.accessToken, undefined);
        assert.equal((await rig.login(EMAIL, NEW_PASSWORD)).status, 200);
    }));

void test("R19: los límites de confirmación y de contraseña actual quedan auditados", () =>
    withRig(async (rig) => {
        const session = await rig.register(EMAIL);
        const confirm = () => rig.call("POST", "/auth/email-verification/confirm", { token: "falso" });
        for (let index = 0; index < 10; index += 1) await confirm();
        assert.ok(!(await auditedActions(rig)).includes("auth.account_email_throttled"));
        assert.equal((await confirm()).status, 429);
        assert.equal((await reset(rig, "falso")).status, 429);
        const count = async (action: string) => (await auditedActions(rig)).filter((name) => name === action).length;
        assert.equal(await count("auth.account_email_throttled"), 2);
        const change = () =>
            rig.call(
                "POST",
                "/auth/password",
                { currentPassword: "No-es-la-clave-1", newPassword: NEW_PASSWORD },
                session.access,
            );
        for (let index = 0; index < 5; index += 1) await change();
        assert.equal(await count("auth.login_throttled"), 0);
        assert.equal((await change()).status, 429);
        const patch = await rig.call(
            "PATCH",
            `/usuarios/${session.user.id}`,
            { email: "otra@example.test", currentPassword: RIG_PASSWORD },
            session.access,
        );
        assert.equal(patch.status, 200);
        assert.equal(await count("auth.login_throttled"), 1);
    }));

void test("R12: el canal de tiempo real rechaza un token anterior al cambio de contraseña", () =>
    withRealtimeWorld(async (world) => {
        const user = await world.repos.userRepository.findById(world.ana.id);
        assert.ok(user);
        const changedAt = new Date("2100-01-01T00:00:00.000Z");
        await world.repos.userRepository.save(user.withNewPassword(user.passwordHash ?? "", changedAt));
        const rejection = await connectExpectingRejection(world.app.realtime.wsURL, { token: world.ana.token });
        assert.equal(rejection.status, 401);
    }));

void test("R19: un fallo de la auditoría no cambia las respuestas", () =>
    withRig(async (rig) => {
        await rig.addUser({ email: EMAIL });
        const audit = rig.repos.auditLogRepository;
        Object.assign(audit, { append: () => Promise.reject(new Error("sin bitácora")) });
        const token = await recoveryToken(rig, EMAIL);
        assert.equal((await reset(rig, token)).status, 204);
        assert.equal((await reset(rig, token)).status, 422);
    }));

void test("R29: las cinco rutas están en OpenAPI y User exige emailVerified", () => {
    const document = buildOpenApiDocument();
    for (const path of [
        "/auth/email-verification",
        "/auth/email-verification/confirm",
        "/auth/password-recovery",
        "/auth/password-recovery/confirm",
        "/auth/password",
    ]) {
        assert.ok(document.paths[path], path);
    }
    const user = document.components.schemas.User as { required: string[] };
    assert.ok(user.required.includes("emailVerified"));
});
