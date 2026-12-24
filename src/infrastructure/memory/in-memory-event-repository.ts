import { DomainEvent } from "../../domain/entities/domain-event.js";
import type { StoredDomainEvent } from "../../domain/entities/domain-event.js";
import { isPersonalAggregate } from "../../domain/personal-aggregates.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type { EventSearchQuery, IEventRepository } from "../../domain/repositories/event-repository.js";
import type { SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

function isVisible(stored: StoredDomainEvent, visibility: EventSearchQuery["visibility"]): boolean {
    if (visibility.kind === "all") return true;
    const { groupId, actorId, aggregate } = stored.event;
    if (visibility.kind === "admin") return !(isPersonalAggregate(aggregate) && actorId !== visibility.userId);
    // Un agregado personal con hogar (deudas del hogar) solo lo ve quien lo realizó, aunque el resto comparta el hogar.
    if (isPersonalAggregate(aggregate)) return actorId === visibility.userId;
    return groupId === null ? actorId === visibility.userId : visibility.groupIds.includes(groupId);
}

export class InMemoryEventRepository implements IEventRepository, SnapshotCapable {
    private entries: StoredDomainEvent[] = [];
    private lastSequence = 0;
    private saved: { entries: StoredDomainEvent[]; lastSequence: number } | null = null;

    append(event: DomainEvent): Promise<StoredDomainEvent> {
        this.lastSequence += 1;
        const stored: StoredDomainEvent = { sequence: this.lastSequence, event };
        this.entries.push(stored);
        return Promise.resolve(stored);
    }

    search(query: EventSearchQuery): Promise<Page<StoredDomainEvent>> {
        const matching = this.entries.filter(
            (stored) =>
                isVisible(stored, query.visibility) &&
                (query.type === undefined || stored.event.type === query.type) &&
                (query.aggregate === undefined || stored.event.aggregate === query.aggregate) &&
                (query.aggregateId === undefined || stored.event.aggregateId === query.aggregateId) &&
                (query.groupId === undefined || stored.event.groupId === query.groupId) &&
                (query.from === undefined || stored.event.occurredAt >= query.from) &&
                (query.to === undefined || stored.event.occurredAt < query.to),
        );
        const key =
            query.sortBy === "occurredAt"
                ? (stored: StoredDomainEvent) => stored.event.occurredAt.getTime()
                : (stored: StoredDomainEvent) => stored.sequence;
        return Promise.resolve(paginate(sortedBy(matching, key, query.order ?? "desc"), query));
    }

    readAfter(sequence: number, limit: number): Promise<StoredDomainEvent[]> {
        return Promise.resolve(this.entries.filter((stored) => stored.sequence > sequence).slice(0, limit));
    }

    eraseActor(userId: string): Promise<void> {
        this.entries = this.entries.flatMap((stored) => {
            const { event } = stored;
            if (event.actorId !== userId) return [stored];
            if (event.groupId === null) return [];
            return [{ ...stored, event: DomainEvent.restore({ ...event.toProps(), ipAddress: null }) }];
        });
        return Promise.resolve();
    }

    snapshot(): void {
        this.saved = { entries: [...this.entries], lastSequence: this.lastSequence };
    }

    rollback(): void {
        if (this.saved) {
            this.entries = this.saved.entries;
            this.lastSequence = this.saved.lastSequence;
            this.saved = null;
        }
    }
}
