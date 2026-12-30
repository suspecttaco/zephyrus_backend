import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainAggregate, DomainEventType } from "../src/domain/domain-event-types.js";
import {
    ALL_AUDIT_ACTIONS,
    ALL_AUDIT_ENTITIES,
    AuditOutcome,
    OUTCOME_OF,
    REASONS_OF,
    SecurityAuditAction,
    SecurityAuditEntity,
    isSecurityAuditAction,
    securityEntityOf,
} from "../src/domain/security-audit-types.js";

void test("R1: el catalogo de seguridad son exactamente dieciocho acciones", () => {
    assert.deepEqual(Object.values(SecurityAuditAction), [
        "auth.login_succeeded",
        "auth.login_failed",
        "auth.login_throttled",
        "auth.register_succeeded",
        "auth.register_failed",
        "access.denied",
        "security.audit_suppressed",
        "auth.refresh_reuse_detected",
        "auth.refresh_throttled",
        "auth.password_reset_requested",
        "auth.password_reset_completed",
        "auth.password_changed",
        "auth.email_verified",
        "auth.account_token_rejected",
        "auth.password_change_failed",
        "auth.account_email_throttled",
        "auth.change_code_requested",
        "auth.change_code_rejected",
        "auth.account_deleted",
        "auth.account_deletion_blocked",
        "auth.google_linked",
        "auth.google_unlinked",
        "auth.google_rejected",
    ]);
    assert.deepEqual(Object.values(SecurityAuditEntity), ["auth", "access", "security"]);
    assert.deepEqual(Object.values(AuditOutcome), ["success", "failure", "denied", "throttled", "suppressed"]);
});

void test("R1: la entidad es el prefijo de la accion", () => {
    for (const action of Object.values(SecurityAuditAction)) {
        assert.equal(securityEntityOf(action), action.split(".")[0]);
        assert.ok((Object.values(SecurityAuditEntity) as string[]).includes(securityEntityOf(action)));
    }
});

void test("R1: correspondencia fija accion -> resultado", () => {
    assert.deepEqual(OUTCOME_OF, {
        "auth.login_succeeded": "success",
        "auth.register_succeeded": "success",
        "auth.login_failed": "failure",
        "auth.register_failed": "failure",
        "auth.login_throttled": "throttled",
        "access.denied": "denied",
        "security.audit_suppressed": "suppressed",
        "auth.refresh_reuse_detected": "failure",
        "auth.refresh_throttled": "throttled",
        "auth.password_reset_requested": "success",
        "auth.password_reset_completed": "success",
        "auth.password_changed": "success",
        "auth.email_verified": "success",
        "auth.account_token_rejected": "failure",
        "auth.password_change_failed": "failure",
        "auth.account_email_throttled": "throttled",
        "auth.change_code_requested": "success",
        "auth.change_code_rejected": "failure",
        "auth.account_deleted": "success",
        "auth.account_deletion_blocked": "failure",
        "auth.google_linked": "success",
        "auth.google_unlinked": "success",
        "auth.google_rejected": "failure",
    });
});

void test("R1: motivos cerrados por accion", () => {
    assert.deepEqual(REASONS_OF["auth.login_failed"], ["unknown_subject", "bad_password"]);
    assert.deepEqual(REASONS_OF["auth.login_throttled"], ["rate_limited"]);
    assert.deepEqual(REASONS_OF["auth.register_failed"], ["email_taken"]);
    assert.deepEqual(REASONS_OF["access.denied"], ["insufficient_role", "not_owner_or_member", "policy_rule"]);
    assert.deepEqual(REASONS_OF["security.audit_suppressed"], ["burst_key", "burst_ip"]);
    assert.deepEqual(REASONS_OF["auth.refresh_throttled"], ["rate_limited"]);
    assert.deepEqual(REASONS_OF["auth.refresh_reuse_detected"], []);
    assert.deepEqual(REASONS_OF["auth.login_succeeded"], []);
    assert.deepEqual(REASONS_OF["auth.register_succeeded"], []);
});

void test("R1: el catalogo de N6a son 64 tipos, 15 agregados y la union 87 acciones y 18 entidades", () => {
    assert.equal(Object.values(DomainEventType).length, 64);
    assert.equal(Object.values(DomainAggregate).length, 15);
    assert.equal(ALL_AUDIT_ACTIONS.length, 87);
    assert.equal(new Set(ALL_AUDIT_ACTIONS).size, 87);
    assert.equal(ALL_AUDIT_ENTITIES.length, 18);
    assert.equal(isSecurityAuditAction("access.denied"), true);
    assert.equal(isSecurityAuditAction("expense.created"), false);
    assert.equal(isSecurityAuditAction(7), false);
});
