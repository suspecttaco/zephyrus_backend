import { aggregateOf, isDomainEventType } from "../domain-event-types.js";
import type { DomainAggregate, DomainEventType } from "../domain-event-types.js";
import { DomainValidationError } from "../errors.js";
import { optionalJsonState, requiredUuid } from "../json-state.js";
import type { JsonObject, JsonValue } from "../json-state.js";
import { validDate } from "../text.js";
import type { DomainEvent } from "./domain-event.js";

const MAX_IP_LENGTH = 45;
const SENSITIVE_KEY = /password|hash|token|secret|credential|authorization|email/i;

export interface AuditEntryProps {
    id: string;
    eventId: string;
    action: DomainEventType;
    entity: DomainAggregate;
    entityId: string;
    groupId: string | null;
    actorId: string;
    ipAddress: string | null;
    occurredAt: Date;
    before: JsonObject | null;
    after: JsonObject | null;
}

export interface StoredAuditEntry {
    sequence: number;
    entry: AuditEntry;
}

// Defensa en profundidad: la lista blanca de event-snapshots sigue siendo la fuente; esto falla cerrado si alguien la amplía mal.
function assertNoSensitiveKeys(value: JsonValue, label: string): void {
    if (Array.isArray(value)) {
        for (const item of value) assertNoSensitiveKeys(item, label);
        return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, item] of Object.entries(value)) {
        if (SENSITIVE_KEY.test(key)) throw new DomainValidationError(`${label} contains a sensitive key`);
        assertNoSensitiveKeys(item, label);
    }
}

function auditState(value: unknown, label: string): JsonObject | null {
    const state = optionalJsonState(value, label);
    if (state !== null) assertNoSensitiveKeys(state, label);
    return state;
}

export class AuditEntry {
    readonly id: string;
    readonly eventId: string;
    readonly action: DomainEventType;
    readonly entity: DomainAggregate;
    readonly entityId: string;
    readonly groupId: string | null;
    readonly actorId: string;
    readonly ipAddress: string | null;
    readonly occurredAt: Date;
    readonly before: JsonObject | null;
    readonly after: JsonObject | null;

    private constructor(props: AuditEntryProps) {
        this.id = props.id;
        this.eventId = props.eventId;
        this.action = props.action;
        this.entity = props.entity;
        this.entityId = props.entityId;
        this.groupId = props.groupId;
        this.actorId = props.actorId;
        this.ipAddress = props.ipAddress;
        this.occurredAt = props.occurredAt;
        this.before = props.before;
        this.after = props.after;
    }

    toProps(): AuditEntryProps {
        return {
            id: this.id,
            eventId: this.eventId,
            action: this.action,
            entity: this.entity,
            entityId: this.entityId,
            groupId: this.groupId,
            actorId: this.actorId,
            ipAddress: this.ipAddress,
            occurredAt: this.occurredAt,
            before: this.before,
            after: this.after,
        };
    }

    static create(props: AuditEntryProps): AuditEntry {
        if (!isDomainEventType(props.action)) throw new DomainValidationError(`unknown action ${String(props.action)}`);
        if (props.entity !== aggregateOf(props.action)) {
            throw new DomainValidationError("the entity does not match the action");
        }
        const ipAddress = props.ipAddress;
        if (ipAddress !== null && (typeof ipAddress !== "string" || !ipAddress || ipAddress.length > MAX_IP_LENGTH)) {
            throw new DomainValidationError("ipAddress must be null or a short non-empty text");
        }
        return new AuditEntry({
            id: requiredUuid(props.id, "audit entry id"),
            eventId: requiredUuid(props.eventId, "eventId"),
            action: props.action,
            entity: props.entity,
            entityId: requiredUuid(props.entityId, "entityId"),
            groupId: props.groupId === null ? null : requiredUuid(props.groupId, "groupId"),
            actorId: requiredUuid(props.actorId, "actorId"),
            ipAddress,
            occurredAt: validDate(props.occurredAt, "occurredAt"),
            before: auditState(props.before, "before"),
            after: auditState(props.after, "after"),
        });
    }

    // El payload se omite a propósito: es un resumen derivable de before/after y no pasa por la guardia de claves.
    static fromEvent(event: DomainEvent, id: string): AuditEntry {
        return AuditEntry.create({
            id,
            eventId: event.id,
            action: event.type,
            entity: event.aggregate,
            entityId: event.aggregateId,
            groupId: event.groupId,
            actorId: event.actorId,
            ipAddress: event.ipAddress,
            occurredAt: event.occurredAt,
            before: event.before,
            after: event.after,
        });
    }

    static restore(props: AuditEntryProps): AuditEntry {
        return AuditEntry.create(props);
    }
}
