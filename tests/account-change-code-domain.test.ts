import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountEmailThrottle } from "../src/application/account-email-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import {
    deriveAccountCodeKey,
    generateAccountCode,
    hashAccountCode,
    matchesAccountCode,
} from "../src/domain/account-code.js";
import { newAccountToken } from "../src/domain/entities/account-token.js";
import { AccountRejectedError } from "../src/domain/errors.js";
import { composeAccountEmail } from "../src/infrastructure/mail/templates.js";
import { fakeClock } from "./support/auth-support.js";

const KEY = deriveAccountCodeKey(new TextEncoder().encode("secreto-de-prueba"));
const BINDING = { id: "fila-1", userId: "usuario-1", purpose: "change_password" } as const;

void test("R4: el código son seis dígitos y conserva los ceros a la izquierda", () => {
    const codes = Array.from({ length: 4000 }, generateAccountCode);
    for (const code of codes) assert.match(code, /^\d{6}$/);
    assert.ok(codes.some((code) => code.startsWith("0")));
    assert.ok(new Set(codes).size > 3900);
});

void test("R5: el HMAC cambia con la clave, la fila, el usuario, el propósito y el código", () => {
    const base = hashAccountCode(KEY, BINDING, "012345");
    assert.match(base, /^[0-9a-f]{64}$/);
    const variants = [
        hashAccountCode(deriveAccountCodeKey(new TextEncoder().encode("otro")), BINDING, "012345"),
        hashAccountCode(KEY, { ...BINDING, id: "fila-2" }, "012345"),
        hashAccountCode(KEY, { ...BINDING, userId: "usuario-2" }, "012345"),
        hashAccountCode(KEY, { ...BINDING, purpose: "change_email" }, "012345"),
        hashAccountCode(KEY, BINDING, "012346"),
    ];
    assert.equal(new Set([base, ...variants]).size, 6);
    assert.equal(matchesAccountCode(base, hashAccountCode(KEY, BINDING, "012345")), true);
    assert.equal(matchesAccountCode(base, variants[4]), false);
});

void test("R6: un código caduca a los diez minutos y nace sin intentos", () => {
    const now = new Date("2026-12-24T10:00:00.000Z");
    for (const purpose of ["change_password", "change_email"] as const) {
        const token = newAccountToken({ ...BINDING, purpose, tokenHash: "a".repeat(64), email: "a@b.test", now });
        assert.equal(token.expiresAt.getTime() - now.getTime(), 10 * 60_000);
        assert.equal(token.attempts, 0);
    }
});

void test("R18: cada razón de rechazo señala su campo", () => {
    assert.equal(new AccountRejectedError("code_required").field, "code");
    assert.equal(new AccountRejectedError("code_invalid_or_expired").field, "code");
    assert.equal(new AccountRejectedError("email_not_verified").field, "email");
});

void test("R19: 60 s, 3 por hora y 10 al día por cuenta y propósito", async () => {
    const clock = fakeClock();
    const throttle = new AccountEmailThrottle(new MemoryLoginAttemptStore(() => clock.now().getTime()), {
        maxPerAccount: 3,
        maxPerIp: 1000,
    });
    const ask = (purpose: "change_password" | "change_email" = "change_password") =>
        throttle.consume(purpose, "cuenta", "1.2.3.4");
    assert.equal(await ask(), 0);
    assert.equal(await ask(), 60);
    clock.advance(61);
    assert.equal(await ask(), 0);
    clock.advance(61);
    assert.equal(await ask(), 0);
    clock.advance(61);
    assert.ok((await ask()) > 60);
    assert.equal(await ask("change_email"), 0);
    let granted = 3;
    while (granted < 10) {
        clock.advance(3601);
        assert.equal(await ask(), 0);
        granted += 1;
    }
    clock.advance(3601);
    assert.ok((await ask()) > 3600);
    clock.advance(86_400);
    assert.equal(await ask(), 0);
});

void test("R21: el correo del código no lleva enlace ni el código en el asunto", () => {
    for (const kind of ["change_password_code", "change_email_code"] as const) {
        const mail = composeAccountEmail(kind, { link: null, code: "004217" });
        assert.match(mail.text, /Código: 004217/);
        assert.match(mail.text, /10 minutos/);
        assert.match(mail.html, /<strong>004217<\/strong>/);
        assert.doesNotMatch(mail.subject, /\d/);
        assert.doesNotMatch(mail.text + mail.html, /https?:|<a /);
    }
    assert.match(composeAccountEmail("change_password_code", { link: null, code: "1" }).subject, /contraseña/);
    assert.match(composeAccountEmail("change_email_code", { link: null, code: "1" }).subject, /correo/);
});
