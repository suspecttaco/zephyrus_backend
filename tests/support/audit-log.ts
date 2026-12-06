import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { DomainEventType, aggregateOf } from "../../src/domain/domain-event-types.js";
import { AuditEntry } from "../../src/domain/entities/audit-entry.js";
import type { AuditEntryProps, StoredAuditEntry } from "../../src/domain/entities/audit-entry.js";
import type { StoredDomainEvent } from "../../src/domain/entities/domain-event.js";
import type { IAuditLogRepository, StoredAuditRecord } from "../../src/domain/repositories/audit-log-repository.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";

export function auditProps(overrides: Partial<AuditEntryProps> = {}): AuditEntryProps {
    const action = overrides.action ?? DomainEventType.EXPENSE_CREATED;
    return {
        id: randomUUID(),
        eventId: randomUUID(),
        action,
        entity: aggregateOf(action),
        entityId: randomUUID(),
        groupId: randomUUID(),
        actorId: randomUUID(),
        ipAddress: "127.0.0.1",
        occurredAt: new Date("2026-11-20T10:00:00.000Z"),
        before: null,
        after: { id: "x" },
        ...overrides,
    };
}

export function makeAuditEntry(overrides: Partial<AuditEntryProps> = {}): AuditEntry {
    return AuditEntry.create(auditProps(overrides));
}

export async function allEvents(events: IEventRepository): Promise<StoredDomainEvent[]> {
    return events.readAfter(0, 100_000);
}

export async function allRecords(audit: IAuditLogRepository): Promise<StoredAuditRecord[]> {
    const page = await audit.search({
        visibility: { kind: "all" },
        page: 1,
        limit: 100_000,
        sortBy: "sequence",
        order: "asc",
    });
    return page.items;
}

// Solo las entradas de dominio: las de seguridad no tienen evento y se concilian aparte.
export async function allEntries(audit: IAuditLogRepository): Promise<StoredAuditEntry[]> {
    const records = await allRecords(audit);
    return records.flatMap((record) =>
        record.kind === "domain" ? [{ sequence: record.sequence, entry: record.entry }] : [],
    );
}

const SENSITIVE = /password|hash|token|secret|credential|authorization|email/i;

export function keysDeep(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(keysDeep);
    if (typeof value !== "object" || value === null) return [];
    return Object.entries(value).flatMap(([key, item]) => [key, ...keysDeep(item)]);
}

// Conciliacion en ambos sentidos: cada evento tiene su entrada con los mismos campos y no hay entradas sin evento.
export async function assertReconciled(
    repos: { eventRepository: IEventRepository; auditLogRepository: IAuditLogRepository },
    label = "",
): Promise<number> {
    const events = await allEvents(repos.eventRepository);
    const entries = await allEntries(repos.auditLogRepository);
    assert.equal(entries.length, events.length, `${label} conteo evento != entrada`);
    const byEvent = new Map(entries.map((stored) => [stored.entry.eventId, stored]));
    assert.equal(byEvent.size, entries.length, `${label} eventId repetido`);
    for (const { event } of events) {
        const stored = byEvent.get(event.id);
        assert.ok(stored, `${label} evento ${event.type} sin entrada`);
        const { entry } = stored;
        assert.equal(entry.action, event.type);
        assert.equal(entry.entity, event.aggregate);
        assert.equal(entry.entityId, event.aggregateId);
        assert.equal(entry.groupId, event.groupId);
        assert.equal(entry.actorId, event.actorId);
        assert.equal(entry.ipAddress, event.ipAddress);
        assert.equal(entry.occurredAt.getTime(), event.occurredAt.getTime());
        assert.deepEqual(entry.before, event.before);
        assert.deepEqual(entry.after, event.after);
        assert.deepEqual(
            keysDeep([entry.before, entry.after]).filter((key) => SENSITIVE.test(key)),
            [],
        );
    }
    return entries.length;
}
