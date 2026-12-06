import { createHmac } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SubjectFingerprint } from "../src/application/security-subject-fingerprint.js";

const KEY_A = "clave-de-auditoria-a-0123456789";
const KEY_B = "clave-de-auditoria-b-0123456789";

void test("R3: 16 hex deterministas con la misma clave y distintos con otra", () => {
    const a = SubjectFingerprint.derive({ explicit: KEY_A });
    const again = SubjectFingerprint.derive({ explicit: KEY_A });
    const b = SubjectFingerprint.derive({ explicit: KEY_B });
    const value = a.of("ana@example.com");
    assert.match(value, /^[0-9a-f]{16}$/);
    assert.equal(again.of("ana@example.com"), value);
    assert.notEqual(b.of("ana@example.com"), value);
    assert.notEqual(a.of("beto@example.com"), value);
});

void test("R3: normaliza mayusculas y espacios laterales", () => {
    const fingerprint = SubjectFingerprint.derive({ explicit: KEY_A });
    assert.equal(fingerprint.of("  ANA@Example.COM \n"), fingerprint.of("ana@example.com"));
});

void test("R3: no contiene el correo y es HMAC-SHA256 truncado de la clave derivada con separacion de dominio", () => {
    const fingerprint = SubjectFingerprint.derive({ explicit: KEY_A });
    const value = fingerprint.of("ana@example.com");
    assert.ok(!value.includes("ana"));
    const derived = createHmac("sha256", KEY_A).update("sgfpc.audit.subject.v1").digest();
    const expected = createHmac("sha256", derived).update("ana@example.com").digest("hex").slice(0, 16);
    assert.equal(value, expected);
    assert.notEqual(value, createHmac("sha256", KEY_A).update("ana@example.com").digest("hex").slice(0, 16));
});

void test("R3: sin clave explicita usa el secreto de firma y sin ninguno es aleatoria por instancia", () => {
    const fromSecret = SubjectFingerprint.derive({ fallbackSecret: KEY_A });
    assert.equal(fromSecret.of("a@b.co"), SubjectFingerprint.derive({ explicit: KEY_A }).of("a@b.co"));
    assert.equal(
        SubjectFingerprint.derive({ explicit: KEY_B, fallbackSecret: KEY_A }).of("a@b.co"),
        SubjectFingerprint.derive({ explicit: KEY_B }).of("a@b.co"),
    );
    const first = SubjectFingerprint.derive({});
    const second = SubjectFingerprint.derive({});
    assert.equal(first.of("a@b.co"), first.of("a@b.co"));
    assert.notEqual(first.of("a@b.co"), second.of("a@b.co"));
});

void test("R3: acepta la clave como bytes", () => {
    const bytes = SubjectFingerprint.derive({ explicit: new TextEncoder().encode(KEY_A) });
    assert.equal(bytes.of("x@y.zz"), SubjectFingerprint.derive({ explicit: KEY_A }).of("x@y.zz"));
});
