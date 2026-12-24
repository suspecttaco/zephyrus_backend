import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { CODE_KEY, RIG_PASSWORD, startAccountRig } from "./support/account-rig.js";
import type { AccountRig } from "./support/account-rig.js";
import { captureConsole } from "./support/auth-support.js";
import { allSecurity } from "./support/security-audit.js";

const NEW_PASSWORD = "Otra-clave-segura-2";
const WRONG_PASSWORD = "No-es-la-clave-1";
const EMAIL = "ana@example.test";
const NEXT_EMAIL = "nueva@example.test";

async function withRig(
    body: (rig: AccountRig) => Promise<void>,
    options: Parameters<typeof startAccountRig>[0] = {},
): Promise<void> {
    const rig = await startAccountRig({
        changeCode: true,
        env: { ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX: "1000" },
        ...options,
    });
    try {
        await body(rig);
    } finally {
        await rig.close();
    }
}

const reasonOf = (body: Record<string, unknown>): string | undefined =>
    (body.error as { details?: { reason?: string }[] } | undefined)?.details?.[0]?.reason;

const audited = async (rig: AccountRig, action: string): Promise<number> =>
    (await allSecurity(rig.repos.auditLogRepository)).filter((record) => record.entry.action === action).length;

async function signedIn(rig: AccountRig, options: Parameters<AccountRig["addUser"]>[0] = {}) {
    const user = await rig.addUser({ email: EMAIL, verified: true, ...options });
    const login = async (password: string = RIG_PASSWORD) =>
        String((await rig.login(user.email.toString(), password)).body.accessToken);
    return { user, token: await login(), login };
}

const askCode = (rig: AccountRig, token: string, purpose: "password" | "email", currentPassword = RIG_PASSWORD) =>
    rig.call("POST", "/auth/change-code", { purpose, currentPassword }, token);

async function newCode(rig: AccountRig, token: string, purpose: "password" | "email"): Promise<string> {
    rig.clock.advance(61);
    assert.equal((await askCode(rig, token, purpose)).status, 202);
    await rig.flush();
    return rig.lastCode();
}

const changePassword = (rig: AccountRig, token: string, code?: string, currentPassword = RIG_PASSWORD) =>
    rig.call(
        "POST",
        "/auth/password",
        { currentPassword, newPassword: NEW_PASSWORD, ...(code === undefined ? {} : { code }) },
        token,
    );

const patchUser = (rig: AccountRig, token: string, id: string, body: unknown) =>
    rig.call("PATCH", `/usuarios/${id}`, body, token);

const otherCode = (code: string): string => (code === "000000" ? "000001" : "000000");

void test("R1, R4, R5, R21: se pide con la contraseña y llega al correo actual sin dejar el código a la vista", () =>
    withRig(async (rig) => {
        const { user, token } = await signedIn(rig);
        const queued: unknown[] = [];
        const original = rig.queue.enqueue.bind(rig.queue);
        rig.queue.enqueue = (name, data, options) => {
            queued.push(data);
            return original(name, data, options);
        };
        const logs = captureConsole();
        try {
            const reply = await askCode(rig, token, "password");
            assert.equal(reply.status, 202);
            assert.deepEqual(reply.body, {});
            await rig.flush();
        } finally {
            logs.restore();
        }
        const code = rig.lastCode();
        const mail = rig.mailer.sent[0];
        assert.equal(rig.mailer.sent.length, 1);
        assert.equal(mail.to, EMAIL);
        assert.doesNotMatch(mail.subject, /\d/);
        assert.deepEqual(queued, [{ kind: "change_password_code", userId: user.id }]);
        assert.ok(!logs.output().includes(code));
        const stored = await rig.repos.accountTokenRepository.registerAttempt(
            user.id,
            "change_password",
            rig.clock.now(),
            5,
        );
        assert.ok(stored);
        assert.match(stored.tokenHash, /^[0-9a-f]{64}$/);
        assert.ok(!stored.tokenHash.includes(code));
        const audit = JSON.stringify(await allSecurity(rig.repos.auditLogRepository));
        assert.equal(await audited(rig, "auth.change_code_requested"), 1);
        assert.ok(!audit.includes(code) && !audit.includes(EMAIL) && !audit.includes(RIG_PASSWORD));
        const withTarget = { purpose: "email", currentPassword: RIG_PASSWORD, email: NEXT_EMAIL };
        assert.equal((await rig.call("POST", "/auth/change-code", withTarget, token)).status, 400);
        assert.equal((await askCode(rig, "sin-sesion", "password")).status, 401);
    }));

void test("R2, R24: sin envío de correo responde 204 y los cambios se hacen como antes, confirmado o no", () =>
    withRig(
        async (rig) => {
            const { user, token, login } = await signedIn(rig, { verified: false });
            assert.equal((await askCode(rig, token, "password", WRONG_PASSWORD)).status, 204);
            assert.equal((await askCode(rig, token, "email")).status, 204);
            assert.equal((await patchUser(rig, token, user.id, { email: NEXT_EMAIL })).status, 200);
            rig.clock.advance(2);
            assert.equal((await changePassword(rig, token)).status, 200);
            await rig.flush();
            assert.ok(rig.mailer.sent.every((mail) => !mail.text.includes("Código")));
            assert.ok(await login(NEW_PASSWORD));
        },
        { changeCode: false },
    ));

void test("R3: con la contraseña mala no se envía nada y cuenta en el freno de login", () =>
    withRig(async (rig) => {
        const { token } = await signedIn(rig);
        for (let index = 0; index < 5; index += 1) {
            const reply = await askCode(rig, token, "password", WRONG_PASSWORD);
            assert.equal(reply.status, 422);
            assert.equal(reasonOf(reply.body), "current_password_incorrect");
        }
        assert.equal((await askCode(rig, token, "password")).status, 429);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 0);
    }));

void test("R16, R17: sin confirmar no se pide ni se cambia nada; el resto sigue igual", () =>
    withRig(async (rig) => {
        const { user, token } = await signedIn(rig, { verified: false });
        const rejected = [
            await askCode(rig, token, "password"),
            await askCode(rig, token, "email", WRONG_PASSWORD),
            await changePassword(rig, token, "123456"),
            await patchUser(rig, token, user.id, {
                email: NEXT_EMAIL,
                currentPassword: RIG_PASSWORD,
                code: "123456",
            }),
        ];
        for (const reply of rejected) {
            assert.equal(reply.status, 422);
            assert.equal(reasonOf(reply.body), "email_not_verified");
        }
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 0);
        assert.deepEqual(await rig.repos.userRepository.findById(user.id), user);
        assert.equal((await patchUser(rig, token, user.id, { name: "Otro nombre" })).status, 200);
        assert.equal((await rig.call("POST", "/auth/password-recovery", { email: EMAIL })).status, 202);
        await rig.flush();
        const recovery = { token: rig.lastToken(), newPassword: NEW_PASSWORD };
        assert.equal((await rig.call("POST", "/auth/password-recovery/confirm", recovery)).status, 204);
    }));

void test("R19, R22: pedir dos veces seguidas da 429 con Retry-After y queda auditado", () =>
    withRig(async (rig) => {
        const { token } = await signedIn(rig);
        assert.equal((await askCode(rig, token, "password")).status, 202);
        const limited = await askCode(rig, token, "password");
        assert.equal(limited.status, 429);
        assert.equal(limited.headers.get("retry-after"), "60");
        assert.equal((await askCode(rig, token, "email")).status, 202);
        assert.equal(await audited(rig, "auth.account_email_throttled"), 1);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 2);
    }));

void test("R11, R12, R18: hace falta el código y la contraseña mala no gasta intentos", () =>
    withRig(async (rig) => {
        const { token, login } = await signedIn(rig);
        const code = await newCode(rig, token, "password");
        const missing = await changePassword(rig, token);
        assert.equal(missing.status, 422);
        assert.equal(reasonOf(missing.body), "code_required");
        for (const malformed of ["12345", "1234567", "abcdef"]) {
            assert.equal((await changePassword(rig, token, malformed)).status, 400);
        }
        for (let index = 0; index < 4; index += 1) {
            const reply = await changePassword(rig, token, otherCode(code), WRONG_PASSWORD);
            assert.equal(reasonOf(reply.body), "current_password_incorrect");
        }
        for (let index = 0; index < 4; index += 1) {
            const reply = await changePassword(rig, token, otherCode(code));
            assert.equal(reply.status, 422);
            assert.equal(reasonOf(reply.body), "code_invalid_or_expired");
        }
        assert.equal(await audited(rig, "auth.change_code_rejected"), 4);
        rig.clock.advance(2);
        const changed = await changePassword(rig, token, code);
        assert.equal(changed.status, 200);
        assert.ok(changed.body.accessToken);
        await rig.flush();
        assert.match(rig.mailer.sent[rig.mailer.sent.length - 1].subject, /contraseña de Zephyrus cambió/);
        const reused = await changePassword(rig, await login(NEW_PASSWORD), code, NEW_PASSWORD);
        assert.equal(reasonOf(reused.body), "code_invalid_or_expired");
    }));

void test("R6: a los diez minutos el código ya no vale", () =>
    withRig(async (rig) => {
        const { token, login } = await signedIn(rig);
        const code = await newCode(rig, token, "password");
        rig.clock.advance(10 * 60);
        const expired = await changePassword(rig, await login(), code);
        assert.equal(expired.status, 422);
        assert.equal(reasonOf(expired.body), "code_invalid_or_expired");
    }));

void test("R7: tras cinco intentos el sexto se rechaza aunque sea correcto, también en paralelo", () =>
    withRig(async (rig) => {
        const { user, token } = await signedIn(rig);
        const code = await newCode(rig, token, "password");
        const replies = await Promise.all(Array.from({ length: 8 }, () => changePassword(rig, token, otherCode(code))));
        for (const reply of replies) assert.equal(reasonOf(reply.body), "code_invalid_or_expired");
        const sixth = await changePassword(rig, token, code);
        assert.equal(reasonOf(sixth.body), "code_invalid_or_expired");
        assert.equal((await rig.repos.userRepository.findById(user.id))?.passwordHash, user.passwordHash);
        assert.equal((await changePassword(rig, token, await newCode(rig, token, "password"))).status, 200);
    }));

void test("R8: de dos usos concurrentes del mismo código solo gana uno", () =>
    withRig(async (rig) => {
        const { token } = await signedIn(rig);
        const code = await newCode(rig, token, "password");
        rig.clock.advance(2);
        const statuses = (await Promise.all([1, 2].map(() => changePassword(rig, token, code)))).map(
            (reply) => reply.status,
        );
        assert.equal(statuses.filter((status) => status === 200).length, 1, String(statuses));
        assert.ok(
            statuses.every((status) => [200, 401, 422].includes(status)),
            String(statuses),
        );
    }));

void test("R9: el código solo vale para su usuario, su propósito, su correo y si es el último", () =>
    withRig(async (rig) => {
        const ana = await signedIn(rig);
        const beto = await signedIn(rig, { email: "beto@example.test" });
        const first = await newCode(rig, ana.token, "password");
        const emailCode = await newCode(rig, ana.token, "email");
        const rejected = async (token: string, code: string) => {
            assert.equal(reasonOf((await changePassword(rig, token, code)).body), "code_invalid_or_expired");
        };
        const betoCode = await newCode(rig, beto.token, "password");
        const second = await newCode(rig, ana.token, "password");
        if (first !== second) await rejected(ana.token, first);
        if (emailCode !== second) await rejected(ana.token, emailCode);
        if (betoCode !== second) await rejected(beto.token, second);
        await rig.repos.userRepository.save(ana.user.withProfile({ email: NEXT_EMAIL }).verifyEmail(rig.clock.now()));
        await rejected(ana.token, second);
    }));

void test("R10: restablecer la contraseña o que un administrador cambie el correo anula los códigos", () =>
    withRig(async (rig) => {
        const ana = await signedIn(rig);
        const admin = await signedIn(rig, { email: "admin@example.test", role: UserRole.HOUSEHOLD_ADMIN });
        const pending = async (purpose: "change_password" | "change_email") =>
            rig.repos.accountTokenRepository.registerAttempt(ana.user.id, purpose, rig.clock.now(), 100);
        await newCode(rig, ana.token, "password");
        await newCode(rig, ana.token, "email");
        assert.ok(await pending("change_password"));
        assert.equal((await rig.call("POST", "/auth/password-recovery", { email: EMAIL })).status, 202);
        await rig.flush();
        rig.clock.advance(2);
        const recovery = { token: rig.lastToken(), newPassword: NEW_PASSWORD };
        assert.equal((await rig.call("POST", "/auth/password-recovery/confirm", recovery)).status, 204);
        assert.equal(await pending("change_password"), null);
        assert.equal(await pending("change_email"), null);
        const token = await ana.login(NEW_PASSWORD);
        rig.clock.advance(61);
        assert.equal((await askCode(rig, token, "password", NEW_PASSWORD)).status, 202);
        await rig.flush();
        assert.ok(await pending("change_password"));
        const edited = await patchUser(rig, admin.token, ana.user.id, { email: NEXT_EMAIL });
        assert.equal(edited.status, 200);
        assert.equal(await pending("change_password"), null);
    }));

void test("R10: cambiar la contraseña o el correo propios anula el código del otro propósito", () =>
    withRig(async (rig) => {
        const ana = await signedIn(rig);
        const beto = await signedIn(rig, { email: "beto@example.test" });
        const pending = async (userId: string, purpose: "change_password" | "change_email") =>
            rig.repos.accountTokenRepository.registerAttempt(userId, purpose, rig.clock.now(), 100);

        await newCode(rig, ana.token, "email");
        const passwordCode = await newCode(rig, ana.token, "password");
        assert.ok(await pending(ana.user.id, "change_email"));
        assert.equal((await changePassword(rig, ana.token, passwordCode)).status, 200);
        assert.equal(await pending(ana.user.id, "change_email"), null);

        await newCode(rig, beto.token, "password");
        const emailCode = await newCode(rig, beto.token, "email");
        assert.ok(await pending(beto.user.id, "change_password"));
        const patch = { email: NEXT_EMAIL, currentPassword: RIG_PASSWORD, code: emailCode };
        assert.equal((await patchUser(rig, beto.token, beto.user.id, patch)).status, 200);
        assert.equal(await pending(beto.user.id, "change_password"), null);
    }));

void test("R13, R14: el correo propio exige contraseña y código; nombre, mismo correo y ajenos no", () =>
    withRig(async (rig) => {
        const { user, token } = await signedIn(rig);
        const patch = (body: unknown) => patchUser(rig, token, user.id, body);
        assert.equal((await patch({ name: "Solo nombre" })).status, 200);
        assert.equal((await patch({ email: EMAIL })).status, 200);
        const code = await newCode(rig, token, "email");
        const noPassword = await patch({ email: NEXT_EMAIL, code });
        assert.equal(reasonOf(noPassword.body), "current_password_required");
        const noCode = await patch({ email: NEXT_EMAIL, currentPassword: RIG_PASSWORD });
        assert.equal(reasonOf(noCode.body), "code_required");
        const wrong = await patch({ email: NEXT_EMAIL, currentPassword: RIG_PASSWORD, code: otherCode(code) });
        assert.equal(reasonOf(wrong.body), "code_invalid_or_expired");
        assert.equal((await patch({ code })).status, 400);
        rig.mailer.sent.length = 0;
        const changed = await patch({ email: NEXT_EMAIL, currentPassword: RIG_PASSWORD, code });
        assert.equal(changed.status, 200);
        assert.equal(changed.body.emailVerified, false);
        await rig.flush();
        assert.deepEqual(rig.mailer.sent.map((mail) => mail.to).sort(), [EMAIL, NEXT_EMAIL]);
        assert.ok(rig.mailer.sent.some((mail) => mail.to === NEXT_EMAIL && mail.text.includes("#token=")));

        const admin = await signedIn(rig, { email: "admin@example.test", role: UserRole.HOUSEHOLD_ADMIN });
        const other = await rig.addUser({ verified: false });
        const byAdmin = await patchUser(rig, admin.token, other.id, { email: "ajeno@example.test" });
        assert.equal(byAdmin.status, 200);
        const own = await patchUser(rig, admin.token, admin.user.id, {
            email: "admin2@example.test",
            currentPassword: RIG_PASSWORD,
        });
        assert.equal(reasonOf(own.body), "code_required");
    }));

void test("R15: un 409 no consume el código, aunque el intento cuenta", () =>
    withRig(async (rig) => {
        const { user, token } = await signedIn(rig);
        await rig.addUser({ email: "ocupado@example.test" });
        const code = await newCode(rig, token, "email");
        const patch = (email: string) => patchUser(rig, token, user.id, { email, currentPassword: RIG_PASSWORD, code });
        assert.equal((await patch("ocupado@example.test")).status, 409);
        const users = rig.repos.userRepository;
        const save = users.save.bind(users);
        users.save = () => Promise.reject(new Error("fallo al guardar"));
        assert.equal((await patch(NEXT_EMAIL)).status, 500);
        users.save = save;
        const row = await rig.repos.accountTokenRepository.registerAttempt(user.id, "change_email", rig.clock.now(), 5);
        assert.equal(row?.attempts, 3);
        assert.equal((await patch(NEXT_EMAIL)).status, 200);
    }));

void test("R20: agotado el tope diario la petición responde 202, no sale el correo y queda un log", () =>
    withRig(
        async (rig) => {
            const { token } = await signedIn(rig);
            await newCode(rig, token, "password");
            const logs = captureConsole();
            try {
                rig.clock.advance(61);
                assert.equal((await askCode(rig, token, "password")).status, 202);
                await rig.flush();
                assert.match(logs.output(), /mail_daily_cap_reached/);
            } finally {
                logs.restore();
            }
            assert.equal(rig.mailer.sent.length, 1);
        },
        { dailyCap: 1 },
    ));

void test("R22: un fallo de la auditoría no cambia las respuestas", () =>
    withRig(async (rig) => {
        const { token } = await signedIn(rig);
        Object.assign(rig.repos.auditLogRepository, { append: () => Promise.reject(new Error("sin bitácora")) });
        const code = await newCode(rig, token, "password");
        assert.equal((await askCode(rig, token, "password")).status, 429);
        assert.equal(reasonOf((await changePassword(rig, token, otherCode(code))).body), "code_invalid_or_expired");
        rig.clock.advance(2);
        assert.equal((await changePassword(rig, token, code)).status, 200);
    }));

void test("R5, R21: un reintento de envío genera otro código y anula el anterior", () =>
    withRig(async (rig) => {
        const { user, token } = await signedIn(rig);
        const first = await newCode(rig, token, "password");
        await rig.dispatcher.dispatch({ kind: "change_password_code", userId: user.id });
        await rig.flush();
        const second = rig.lastCode();
        assert.equal(rig.handler.codeKey, CODE_KEY);
        if (first !== second) {
            assert.equal(reasonOf((await changePassword(rig, token, first)).body), "code_invalid_or_expired");
        }
        rig.clock.advance(2);
        assert.equal((await changePassword(rig, token, second)).status, 200);
    }));

void test("R25: la ruta nueva y el campo code están en OpenAPI", () => {
    const document = buildOpenApiDocument();
    const path = document.paths["/auth/change-code"] as { post: { responses: Record<string, unknown> } };
    assert.deepEqual(Object.keys(path.post.responses).sort(), [
        "202",
        "204",
        "400",
        "401",
        "405",
        "413",
        "415",
        "422",
        "429",
        "default",
    ]);
    for (const [route, method] of [
        ["/auth/password", "post"],
        ["/usuarios/{id}", "patch"],
    ] as const) {
        const operation = (document.paths[route] as Record<string, unknown>)[method];
        assert.match(JSON.stringify(operation), /"code":\{"type":"string","pattern"/);
    }
});
