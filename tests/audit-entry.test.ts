import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { AuditEntry } from "../src/domain/entities/audit-entry.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { auditProps, makeAuditEntry } from "./support/audit-log.js";
import { makeEvent } from "./support/domain-events.js";

const create = (overrides: Parameters<typeof auditProps>[0]) => () => AuditEntry.create(auditProps(overrides));

void test("R1: una entrada completa conserva todos los campos y toProps es identico", () => {
    const props = auditProps({
        action: DomainEventType.SETTLEMENT_STATUS_CHANGED,
        before: { id: "s", status: "A" },
        after: { id: "s", status: "B", lista: [1, { x: 2 }] },
        ipAddress: "::1",
    });
    const entry = AuditEntry.create(props);
    assert.deepEqual(entry.toProps(), props);
    assert.equal(entry.entity, "settlement");
    assert.equal(AuditEntry.restore(props).id, props.id);
});

void test("R1: groupId, ipAddress y estados admiten null", () => {
    const entry = makeAuditEntry({ groupId: null, ipAddress: null, before: null, after: null });
    assert.deepEqual([entry.groupId, entry.ipAddress, entry.before, entry.after], [null, null, null, null]);
});

void test("R1: fromEvent copia exactamente los campos del evento, con la entidad del agregado, y nunca el payload", () => {
    const event = makeEvent({
        type: DomainEventType.EXPENSE_UPDATED,
        payload: { changed: ["description"], secretoDelPayload: "visible solo en el evento" },
        before: { id: "e", description: "a" },
        after: { id: "e", description: "b" },
    });
    const id = randomUUID();
    const entry = AuditEntry.fromEvent(event, id);
    assert.deepEqual(entry.toProps(), {
        id,
        eventId: event.id,
        action: "expense.updated",
        entity: "expense",
        entityId: event.aggregateId,
        groupId: event.groupId,
        actorId: event.actorId,
        ipAddress: event.ipAddress,
        occurredAt: event.occurredAt,
        before: { id: "e", description: "a" },
        after: { id: "e", description: "b" },
    });
    assert.ok(!("payload" in entry));
    assert.doesNotMatch(JSON.stringify(entry), /secretoDelPayload/);
});

void test("R1: accion fuera del catalogo o entidad que no corresponde lanzan DomainValidationError", () => {
    assert.throws(create({ action: "expense.exploded" as never }), DomainValidationError);
    assert.throws(create({ action: DomainEventType.EXPENSE_CREATED, entity: "settlement" }), DomainValidationError);
    assert.throws(create({ entity: "grupo" as never }), DomainValidationError);
});

void test("R1: ids vacios o que no son UUID, y fecha invalida, lanzan DomainValidationError", () => {
    for (const field of ["id", "eventId", "entityId", "actorId", "groupId"] as const) {
        assert.throws(create({ [field]: "" }), DomainValidationError, field);
        assert.throws(create({ [field]: "no-uuid" }), DomainValidationError, field);
    }
    assert.throws(create({ occurredAt: new Date("nope") }), DomainValidationError);
    assert.throws(create({ ipAddress: "" }), DomainValidationError);
    assert.throws(create({ ipAddress: "1".repeat(46) }), DomainValidationError);
    assert.doesNotThrow(create({ ipAddress: "1".repeat(45) }));
});

void test("R1: los ids se normalizan a minusculas", () => {
    const id = randomUUID();
    assert.equal(makeAuditEntry({ id: id.toUpperCase() }).id, id);
});

void test("R1: un estado que no es JSON plano lanza DomainValidationError", () => {
    for (const bad of [
        { f: new Date() },
        { f: () => 1 },
        { f: Number.NaN },
        { f: new Map() },
        { f: 10n },
        [1, 2],
        "texto",
    ]) {
        assert.throws(
            create({ after: bad as never }),
            DomainValidationError,
            JSON.stringify(bad, (_k, v: unknown) => (typeof v === "bigint" ? "bigint" : v)),
        );
        assert.throws(
            create({ before: bad as never }),
            DomainValidationError,
            JSON.stringify(bad, (_k, v: unknown) => (typeof v === "bigint" ? "bigint" : v)),
        );
    }
});

void test("R1: 16 KiB exactos se aceptan y un byte mas se rechaza, medido en bytes UTF-8", () => {
    const overhead = Buffer.byteLength(JSON.stringify({ k: "" }));
    const exact = { k: "a".repeat(16 * 1024 - overhead) };
    assert.doesNotThrow(create({ after: exact }));
    assert.throws(create({ after: { k: "a".repeat(16 * 1024 - overhead + 1) } }), DomainValidationError);
    assert.throws(create({ before: { k: "ñ".repeat(9000) } }), DomainValidationError);
});

void test("R1: los estados quedan congelados en profundidad", () => {
    const entry = makeAuditEntry({ before: { a: { b: [1, { c: 2 }] } }, after: { x: { y: 1 } } });
    assert.ok(Object.isFrozen(entry.before));
    assert.ok(Object.isFrozen(entry.after?.x));
    const inner = (entry.before?.a as { b: unknown[] }).b;
    assert.ok(Object.isFrozen(inner));
    assert.ok(Object.isFrozen(inner[1]));
    assert.throws(() => {
        (entry.after as Record<string, unknown>).nuevo = 1;
    }, TypeError);
});

void test("R2: se rechaza una clave sensible en before, en after y anidada, sin distinguir mayusculas", () => {
    for (const key of [
        "password",
        "passwordHash",
        "PASSWORD",
        "hash",
        "token",
        "accessToken",
        "secret",
        "clientSecret",
        "credential",
        "credentials",
        "authorization",
        "Authorization",
        "email",
        "userEmail",
    ]) {
        assert.throws(create({ before: { [key]: "x" } }), DomainValidationError, `before.${key}`);
        assert.throws(create({ after: { [key]: "x" } }), DomainValidationError, `after.${key}`);
        assert.throws(create({ after: { ok: { deep: { [key]: 1 } } } }), DomainValidationError, `nested.${key}`);
        assert.throws(create({ before: { lista: [{ [key]: 1 }] } }), DomainValidationError, `array.${key}`);
    }
});

void test("R2: las claves permitidas de los snapshots reales se aceptan, y el valor no cuenta, solo el nombre", () => {
    const allowed = {
        id: "u",
        role: "MEMBER",
        amountInCents: 10,
        description: "email y password en el texto no importan",
        notes: null,
        paidInstallments: 0,
        historyEntryId: "h",
    };
    assert.doesNotThrow(create({ after: allowed }));
});

void test("R2: fromEvent rechaza un evento cuyo estado trae una clave sensible", () => {
    const event = makeEvent({ after: { id: "u", passwordHash: "x" } });
    assert.throws(() => AuditEntry.fromEvent(event, randomUUID()), DomainValidationError);
});
