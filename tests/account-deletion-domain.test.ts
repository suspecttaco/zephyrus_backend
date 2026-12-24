import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountTokenPurpose, newAccountToken } from "../src/domain/entities/account-token.js";
import { Notification } from "../src/domain/entities/notification.js";
import { DELETED_USER_NAME, User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { AccountDeletionBlockedError, BusinessConflictError } from "../src/domain/errors.js";
import { SecurityAuditAction } from "../src/domain/security-audit-types.js";

const AT = new Date("2026-05-01T10:00:00.000Z");

void test("R8: anonimizar deja el nombre fijo, un correo inutilizable, rol MEMBER, sin verificación y con fecha", () => {
    const user = User.create({
        id: "11111111-1111-4111-8111-111111111111",
        email: "ana@example.test",
        passwordHash: "hash",
        name: "Ana",
        role: UserRole.HOUSEHOLD_ADMIN,
    }).verifyEmail(AT);
    assert.equal(user.isDeleted(), false);
    const gone = user.anonymize(AT, "!deleted");
    assert.equal(gone.name, DELETED_USER_NAME);
    assert.equal(gone.email.toString(), `deleted+${user.id}@deleted.invalid`);
    assert.equal(gone.passwordHash, "!deleted");
    assert.equal(gone.role, UserRole.MEMBER);
    assert.equal(gone.emailVerifiedAt, null);
    assert.equal(gone.deletedAt?.getTime(), AT.getTime());
    assert.equal(gone.isDeleted(), true);
});

void test("R2: el código de borrado vale 10 minutos", () => {
    const token = newAccountToken({
        id: "22222222-2222-4222-8222-222222222222",
        userId: "11111111-1111-4111-8111-111111111111",
        purpose: AccountTokenPurpose.DELETE_ACCOUNT,
        tokenHash: "a".repeat(64),
        email: "ana@example.test",
        now: AT,
    });
    assert.equal(token.expiresAt.getTime() - AT.getTime(), 10 * 60 * 1000);
});

void test("R24: las dos acciones de bitácora existen y el bloqueo es un conflicto con su razón", () => {
    assert.ok(Object.values(SecurityAuditAction).includes("auth.account_deleted"));
    assert.ok(Object.values(SecurityAuditAction).includes("auth.account_deletion_blocked"));
    const error = new AccountDeletionBlockedError("last_group_admin", ["g"]);
    assert.ok(error instanceof BusinessConflictError);
    assert.equal(error.reason, "last_group_admin");
    assert.deepEqual(error.groupIds, ["g"]);
});

void test("R13: una notificación cambia de texto sin perder el resto", () => {
    const notification = Notification.createCardCutOffReminder({
        id: "33333333-3333-4333-8333-333333333333",
        userId: "11111111-1111-4111-8111-111111111111",
        accountId: "44444444-4444-4444-8444-444444444444",
        cutOffDate: "2026-05-05",
        amountInCents: 100,
        message: "antes",
        createdAt: AT,
    });
    const renamed = notification.withMessage("después");
    assert.equal(renamed.message, "después");
    assert.equal(renamed.id, notification.id);
    assert.equal(renamed.userId, notification.userId);
});
