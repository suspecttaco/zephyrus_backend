import { randomUUID } from "node:crypto";
import { DomainEventType, aggregateOf } from "../../src/domain/domain-event-types.js";
import { DomainEvent } from "../../src/domain/entities/domain-event.js";
import type { DomainEventProps } from "../../src/domain/entities/domain-event.js";

export function eventProps(overrides: Partial<DomainEventProps> = {}): DomainEventProps {
    const type = overrides.type ?? DomainEventType.EXPENSE_CREATED;
    return {
        id: randomUUID(),
        type,
        aggregate: aggregateOf(type),
        aggregateId: randomUUID(),
        groupId: randomUUID(),
        actorId: randomUUID(),
        ipAddress: "127.0.0.1",
        occurredAt: new Date("2026-11-20T10:00:00.000Z"),
        payload: { amountInCents: 100 },
        before: null,
        after: { id: "x" },
        ...overrides,
    };
}

export function makeEvent(overrides: Partial<DomainEventProps> = {}): DomainEvent {
    return DomainEvent.create(eventProps(overrides));
}
