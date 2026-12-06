import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadAuditSubjectConfig } from "../src/infrastructure/security/audit-subject-config.js";

void test("R18: AUDIT_SUBJECT_KEY ausente, vacia o en blanco equivale a sin clave", () => {
    for (const value of [undefined, "", "   "]) {
        assert.deepEqual(loadAuditSubjectConfig({ AUDIT_SUBJECT_KEY: value }), { subjectKey: undefined });
    }
    assert.deepEqual(loadAuditSubjectConfig({}), { subjectKey: undefined });
});

void test("R18: una clave de 16 caracteres o mas se acepta tal cual", () => {
    assert.equal(loadAuditSubjectConfig({ AUDIT_SUBJECT_KEY: "0123456789abcdef" }).subjectKey, "0123456789abcdef");
    assert.equal(loadAuditSubjectConfig({ AUDIT_SUBJECT_KEY: "x".repeat(64) }).subjectKey, "x".repeat(64));
});

void test("R18: una clave corta lanza ConfigError que nombra la variable sin repetir el valor", () => {
    assert.throws(
        () => loadAuditSubjectConfig({ AUDIT_SUBJECT_KEY: "corta-123" }),
        (error: unknown) =>
            error instanceof ConfigError &&
            error.message.includes("AUDIT_SUBJECT_KEY") &&
            !error.message.includes("corta-123"),
    );
});
