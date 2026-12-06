import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SecurityAuditEntry } from "../src/domain/entities/security-audit-entry.js";
import type { SecurityAuditEntryProps } from "../src/domain/entities/security-audit-entry.js";
import { DomainValidationError } from "../src/domain/errors.js";
import type { SecurityAuditAction } from "../src/domain/security-audit-types.js";
import { securityProps } from "./support/security-audit.js";

const SUBJECT = "0123456789abcdef";

const VALID: SecurityAuditEntryProps[] = [
    securityProps({ action: "auth.login_succeeded", actorId: randomUUID() }),
    securityProps(),
    securityProps({ action: "auth.login_throttled", reason: "rate_limited", subject: SUBJECT }),
    securityProps({ action: "auth.register_succeeded", actorId: randomUUID() }),
    securityProps({ action: "auth.register_failed", reason: "email_taken", subject: SUBJECT }),
    securityProps({
        action: "access.denied",
        actorId: randomUUID(),
        entityId: randomUUID(),
        reason: "insufficient_role",
        resource: "GET /api/v1/gastos/:id",
    }),
    securityProps({ action: "security.audit_suppressed", reason: "burst_key", resource: "access.denied" }),
];

void test("R2: cada accion valida construye una entrada y toProps la devuelve igual", () => {
    for (const props of VALID) {
        const entry = SecurityAuditEntry.create(props);
        assert.deepEqual(entry.toProps(), props, props.action);
        assert.equal(SecurityAuditEntry.restore(props).action, props.action);
    }
});

void test("R2: la entrada esta congelada", () => {
    const entry = SecurityAuditEntry.create(securityProps());
    assert.ok(Object.isFrozen(entry));
    assert.throws(() => {
        (entry as { subject: string | null }).subject = "otro";
    }, TypeError);
});

const reject = (overrides: Partial<SecurityAuditEntryProps>, label: string): void => {
    assert.throws(() => SecurityAuditEntry.create(securityProps(overrides)), DomainValidationError, label);
};

void test("R2: rechaza accion fuera del catalogo, entidad, resultado y motivo que no corresponden", () => {
    reject({ action: "expense.created" as SecurityAuditAction }, "accion de dominio");
    reject({ entity: "access" }, "entidad distinta del prefijo");
    reject({ outcome: "success" }, "resultado cruzado");
    reject({ reason: "email_taken" }, "motivo de otra accion");
    reject({ reason: null }, "login_failed sin motivo");
    reject({ action: "auth.login_succeeded", reason: "bad_password", subject: null }, "motivo en accion sin motivos");
});

void test("R2: rechaza UUID, fecha e IP invalidos", () => {
    reject({ id: "no-uuid" }, "id");
    reject({ actorId: "no-uuid" }, "actorId");
    reject({ entityId: "no-uuid" }, "entityId");
    reject({ occurredAt: new Date("nope") }, "fecha");
    reject({ ipAddress: "" }, "ip vacia");
    reject({ ipAddress: "1".repeat(46) }, "ip larga");
});

void test("R2: subject exige 16 hex en minuscula y solo en auth", () => {
    for (const subject of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "zzzzzzzzzzzzzzzz"]) {
        reject({ subject }, subject);
    }
    reject({ subject: "ana@example.com" }, "correo");
    reject({ subject: "Clave1234Clave123" }, "contrasena");
    assert.throws(
        () =>
            SecurityAuditEntry.create(
                securityProps({ action: "access.denied", reason: "policy_rule", resource: "GET /x", subject: SUBJECT }),
            ),
        DomainValidationError,
    );
});

void test("R2: resource de access.denied exige metodo y plantilla sin consulta, espacios ni arroba", () => {
    const denied = (resource: string | null) =>
        securityProps({ action: "access.denied", reason: "policy_rule", resource });
    for (const resource of [
        null,
        "get /api/v1/x",
        "GET api/v1/x",
        "GET /api/v1/x?token=abc",
        "GET /api/v1/ana@example.com",
        "GET /api/v1/a b",
        `GET /${"a".repeat(191)}`,
        "TOOLONGMETHOD /x",
    ]) {
        assert.throws(() => SecurityAuditEntry.create(denied(resource)), DomainValidationError, String(resource));
    }
    assert.doesNotThrow(() => SecurityAuditEntry.create(denied("GET /unmatched")));
});

void test("R2: resource solo existe en access.denied y security.audit_suppressed, y el marcador exige una accion del catalogo", () => {
    reject({ resource: "GET /x" }, "resource en auth");
    const marker = (resource: string | null) =>
        securityProps({ action: "security.audit_suppressed", reason: "burst_ip", resource });
    assert.throws(() => SecurityAuditEntry.create(marker("ana@example.com")), DomainValidationError);
    assert.throws(() => SecurityAuditEntry.create(marker("expense.created")), DomainValidationError);
    assert.throws(() => SecurityAuditEntry.create(marker(null)), DomainValidationError);
});
