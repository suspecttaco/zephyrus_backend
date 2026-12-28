import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ACCOUNT_TOKEN_TTL_MS } from "../src/domain/entities/account-token.js";
import { SupportRequest } from "../src/domain/entities/support-request.js";
import { User } from "../src/domain/entities/user.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { maskEmail } from "../src/domain/value-objects/email.js";

const T0 = new Date("2026-12-28T10:00:00.000Z");
const HOUR = 3_600_000;
const later = (ms: number): Date => new Date(T0.getTime() + ms);

const base = () => ({
    id: randomUUID(),
    userId: randomUUID(),
    requestedBy: randomUUID(),
    reason: "  Perdió el acceso a su buzón  ",
    previousEmail: "ana@example.test",
    now: T0,
});
const emailChange = () => SupportRequest.emailChange({ ...base(), newEmail: "nueva@example.test" });

void test("R10, R13, R15: confirmar no abre el plazo hasta que sale el aviso", () => {
    const created = emailChange();
    assert.equal(created.status, "AWAITING_CONFIRMATION");
    assert.equal(created.reason, "Perdió el acceso a su buzón");
    assert.deepEqual(created.expiresAt, later(48 * HOUR));
    const confirmed = created.confirm(later(HOUR));
    assert.equal(confirmed.status, "SCHEDULED");
    assert.equal(confirmed.appliesAt, null);
    assert.deepEqual(confirmed.deliveryDeadline(), later(49 * HOUR));
    assert.throws(() => confirmed.apply(later(100 * HOUR), true), DomainValidationError);
    const notified = confirmed.delivered(later(2 * HOUR));
    assert.deepEqual(notified.appliesAt, later(26 * HOUR));
    assert.deepEqual(notified.nextAttemptAt, later(26 * HOUR));
    assert.throws(() => notified.apply(later(26 * HOUR - 1), true), DomainValidationError);
    const applied = notified.apply(later(26 * HOUR), true);
    assert.equal(applied.status, "APPLIED");
    assert.deepEqual(applied.deliveryDeadline(), later(74 * HOUR));
    const onlyNew = applied.delivered(later(26 * HOUR));
    assert.deepEqual(onlyNew.nextAttemptAt, applied.nextAttemptAt);
    assert.equal(onlyNew.previousNotified().nextAttemptAt, null);
    assert.equal(applied.abandonDelivery().nextAttemptAt, null);
});

void test("R16, R20: cancelar, fallar y caducar son definitivos", () => {
    const cancelled = emailChange().cancel("USER", later(HOUR));
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(cancelled.nextAttemptAt, null);
    for (const attempt of [
        () => cancelled.cancel("ADMIN", T0),
        () => cancelled.confirm(T0),
        () => cancelled.fail("email_taken", T0),
        () => cancelled.expire(T0),
        () => cancelled.delivered(T0),
    ]) {
        assert.throws(attempt, DomainValidationError);
    }
    assert.equal(emailChange().fail("account_changed", T0).failureReason, "account_changed");
    assert.equal(emailChange().expire(later(48 * HOUR)).status, "EXPIRED");
});

void test("R23: la espera crece 1, 5, 15 y 60 minutos sin pasar de la fecha límite", () => {
    let request = SupportRequest.passwordLink(base());
    const waits: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
        request = request.claimDelivery(T0);
        waits.push(((request.nextAttemptAt?.getTime() ?? 0) - T0.getTime()) / 60_000);
    }
    assert.deepEqual(waits, [1, 5, 15, 60, 60]);
    assert.deepEqual(request.claimDelivery(later(HOUR - 60_000)).nextAttemptAt, later(HOUR));
});

void test("R10: propósitos y vigencias de los enlaces de soporte", () => {
    assert.equal(ACCOUNT_TOKEN_TTL_MS.support_confirm_email, 48 * HOUR);
    assert.equal(ACCOUNT_TOKEN_TTL_MS.support_cancel_email, 96 * HOUR);
});

void test("R4: el motivo se recorta y mide de 10 a 500 caracteres", () => {
    for (const reason of ["corto", "x".repeat(501), "         a         "]) {
        assert.throws(() => SupportRequest.passwordLink({ ...base(), reason }), DomainValidationError);
    }
});

void test("R21: el correo nuevo queda confirmado, sin contraseña, y Google solo si es esa dirección", () => {
    const user = User.create({
        id: randomUUID(),
        email: "ana@example.test",
        passwordHash: "hash",
        name: "Ana",
    }).linkGoogle({ subject: "s", email: "nueva@example.test", linkedAt: T0 });
    const kept = user.withSupportEmail("nueva@example.test", later(HOUR));
    assert.equal(kept.passwordHash, null);
    assert.deepEqual(kept.emailVerifiedAt, later(HOUR));
    assert.deepEqual(kept.credentialsChangedAt, later(HOUR));
    assert.equal(kept.google?.subject, "s");
    assert.equal(user.withSupportEmail("otra@example.test", T0).google, null);
});

void test("R15: el aviso solo muestra el correo nuevo enmascarado", () => {
    assert.equal(maskEmail("juan.perez@dominio.com"), "j***@dominio.com");
});
