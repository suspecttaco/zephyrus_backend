import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { newAccountToken } from "../src/domain/entities/account-token.js";
import { User } from "../src/domain/entities/user.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { generateRefreshToken, hashRefreshToken } from "../src/domain/refresh-token.js";
import { OUTCOME_OF, REASONS_OF, SecurityAuditAction } from "../src/domain/security-audit-types.js";

const AT = new Date("2026-03-03T09:00:00.000Z");

function user(): User {
    return User.create({ id: randomUUID(), email: "ana@example.test", passwordHash: "h", name: "Ana" });
}

void test("R1: un usuario nace sin verificar y el DTO de dominio lo refleja", () => {
    assert.equal(user().toJSON().emailVerified, false);
    assert.equal(user().verifyEmail(AT).toJSON().emailVerified, true);
    assert.deepEqual(user().verifyEmail(AT).verifyEmail(new Date()).emailVerifiedAt, AT);
});

void test("R14: cambiar el correo quita la verificación; el mismo correo no cambia nada", () => {
    const verified = user().verifyEmail(AT);
    assert.equal(verified.withProfile({ email: "OTRA@example.test" }).emailVerifiedAt, null);
    assert.deepEqual(verified.withProfile({ email: " ANA@example.test " }).emailVerifiedAt, AT);
    assert.deepEqual(verified.withProfile({ name: "Otra" }).emailVerifiedAt, AT);
});

void test("R12: la contraseña nueva fecha las credenciales y el rehash no", () => {
    assert.deepEqual(user().withNewPassword("x", AT).credentialsChangedAt, AT);
    assert.equal(user().withPasswordHash("x").credentialsChangedAt, null);
});

void test("R9, R10: el token tiene 256 bits y caduca a las 24 h o a los 30 min", () => {
    const token = generateRefreshToken();
    assert.equal(Buffer.from(token, "base64url").length, 32);
    const base = { id: randomUUID(), userId: randomUUID(), tokenHash: hashRefreshToken(token), email: "a@b.test" };
    const lifetime = (purpose: "verify_email" | "reset_password") =>
        newAccountToken({ ...base, purpose, now: AT }).expiresAt.getTime() - AT.getTime();
    assert.equal(lifetime("verify_email"), 24 * 3_600_000);
    assert.equal(lifetime("reset_password"), 30 * 60_000);
    assert.throws(
        () => newAccountToken({ ...base, tokenHash: token, purpose: "verify_email", now: AT }),
        DomainValidationError,
    );
});

void test("R19: las acciones nuevas tienen resultado y motivos declarados", () => {
    assert.equal(OUTCOME_OF[SecurityAuditAction.AUTH_ACCOUNT_TOKEN_REJECTED], "failure");
    assert.equal(OUTCOME_OF[SecurityAuditAction.AUTH_ACCOUNT_EMAIL_THROTTLED], "throttled");
    assert.equal(OUTCOME_OF[SecurityAuditAction.AUTH_EMAIL_VERIFIED], "success");
    assert.deepEqual(REASONS_OF[SecurityAuditAction.AUTH_PASSWORD_CHANGE_FAILED], ["bad_password"]);
});
