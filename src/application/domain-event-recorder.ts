import { randomUUID } from "node:crypto";
import { aggregateOf } from "../domain/domain-event-types.js";
import type { DomainEventType } from "../domain/domain-event-types.js";
import { DomainEvent } from "../domain/entities/domain-event.js";
import type { JsonObject, StoredDomainEvent } from "../domain/entities/domain-event.js";
import type { IEventRepository } from "../domain/repositories/event-repository.js";
import type { DomainEventBus } from "./domain-event-bus.js";
import type { UnitOfWork } from "./unit-of-work.js";
import { runAfterCommitHook } from "./unit-of-work.js";

export interface DomainEventDraft {
    type: DomainEventType;
    aggregateId: string;
    groupId: string | null;
    context: { ownerUserId: string; ipAddress?: string | null };
    payload?: JsonObject;
    before?: JsonObject | null;
    after?: JsonObject | null;
}

export interface DomainEventRecorder {
    // Debe ser la última escritura de la operación dentro de la unidad de trabajo.
    record(draft: DomainEventDraft): Promise<DomainEvent>;
}

// Punto de extensión transaccional: si lanza, la operación completa se revierte.
export interface TransactionalEventSink {
    onRecorded(stored: StoredDomainEvent): Promise<void>;
}

function buildEvent(draft: DomainEventDraft, id: string, occurredAt: Date): DomainEvent {
    return DomainEvent.create({
        id,
        type: draft.type,
        aggregate: aggregateOf(draft.type),
        aggregateId: draft.aggregateId,
        groupId: draft.groupId,
        actorId: draft.context.ownerUserId,
        ipAddress: draft.context.ipAddress ?? null,
        occurredAt,
        payload: draft.payload ?? {},
        before: draft.before ?? null,
        after: draft.after ?? null,
    });
}

export interface TransactionalRecorderDependencies {
    events: IEventRepository;
    unitOfWork: UnitOfWork;
    bus: DomainEventBus;
    sinks?: readonly TransactionalEventSink[];
    ids?: () => string;
    clock?: () => Date;
}

export class TransactionalDomainEventRecorder implements DomainEventRecorder {
    private readonly ids: () => string;
    private readonly clock: () => Date;
    private readonly sinks: readonly TransactionalEventSink[];

    constructor(private readonly deps: TransactionalRecorderDependencies) {
        this.ids = deps.ids ?? randomUUID;
        this.clock = deps.clock ?? (() => new Date());
        this.sinks = deps.sinks ?? [];
    }

    async record(draft: DomainEventDraft): Promise<DomainEvent> {
        const event = buildEvent(draft, this.ids(), this.clock());
        const stored = await this.deps.events.append(event);
        for (const sink of this.sinks) await sink.onRecorded(stored);

        const deliver = () => {
            this.deps.bus.dispatch(stored);
        };
        // Un doble de UoW sin afterCommit solo aparece en pruebas: se entrega de inmediato.
        if (this.deps.unitOfWork.afterCommit) this.deps.unitOfWork.afterCommit(deliver);
        else runAfterCommitHook(deliver);
        return event;
    }
}

export const noopDomainEventRecorder: DomainEventRecorder = {
    record(draft) {
        return Promise.resolve(buildEvent(draft, randomUUID(), new Date()));
    },
};
