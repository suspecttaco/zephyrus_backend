import { aggregateOf, isDomainEventType } from "../domain-event-types.js";
import type { DomainAggregate, DomainEventType } from "../domain-event-types.js";
import { DomainValidationError } from "../errors.js";
import { validDate } from "../text.js";
import { jsonState, optionalJsonState, requiredUuid } from "../json-state.js";
import type { JsonObject } from "../json-state.js";

export { MAX_EVENT_STATE_BYTES } from "../json-state.js";
export type { JsonObject, JsonValue } from "../json-state.js";

const MAX_IP_LENGTH = 45;

export interface DomainEventProps {
    id: string;
    type: DomainEventType;
    aggregate: DomainAggregate;
    aggregateId: string;
    groupId: string | null;
    actorId: string;
    ipAddress: string | null;
    occurredAt: Date;
    payload: JsonObject;
    before: JsonObject | null;
    after: JsonObject | null;
}

export interface StoredDomainEvent {
    sequence: number;
    event: DomainEvent;
}

export class DomainEvent {
    readonly id: string;
    readonly type: DomainEventType;
    readonly aggregate: DomainAggregate;
    readonly aggregateId: string;
    readonly groupId: string | null;
    readonly actorId: string;
    readonly ipAddress: string | null;
    readonly occurredAt: Date;
    readonly payload: JsonObject;
    readonly before: JsonObject | null;
    readonly after: JsonObject | null;

    private constructor(props: DomainEventProps) {
        this.id = props.id;
        this.type = props.type;
        this.aggregate = props.aggregate;
        this.aggregateId = props.aggregateId;
        this.groupId = props.groupId;
        this.actorId = props.actorId;
        this.ipAddress = props.ipAddress;
        this.occurredAt = props.occurredAt;
        this.payload = props.payload;
        this.before = props.before;
        this.after = props.after;
    }

    toProps(): DomainEventProps {
        return {
            id: this.id,
            type: this.type,
            aggregate: this.aggregate,
            aggregateId: this.aggregateId,
            groupId: this.groupId,
            actorId: this.actorId,
            ipAddress: this.ipAddress,
            occurredAt: this.occurredAt,
            payload: this.payload,
            before: this.before,
            after: this.after,
        };
    }

    static create(props: DomainEventProps): DomainEvent {
        if (!isDomainEventType(props.type)) throw new DomainValidationError(`unknown event type ${String(props.type)}`);
        if (props.aggregate !== aggregateOf(props.type)) {
            throw new DomainValidationError("the aggregate does not match the event type");
        }
        const ipAddress = props.ipAddress;
        if (ipAddress !== null && (typeof ipAddress !== "string" || !ipAddress || ipAddress.length > MAX_IP_LENGTH)) {
            throw new DomainValidationError("ipAddress must be null or a short non-empty text");
        }
        return new DomainEvent({
            id: requiredUuid(props.id, "event id"),
            type: props.type,
            aggregate: props.aggregate,
            aggregateId: requiredUuid(props.aggregateId, "aggregateId"),
            groupId: props.groupId === null ? null : requiredUuid(props.groupId, "groupId"),
            actorId: requiredUuid(props.actorId, "actorId"),
            ipAddress,
            occurredAt: validDate(props.occurredAt, "occurredAt"),
            payload: jsonState(props.payload, "payload"),
            before: optionalJsonState(props.before, "before"),
            after: optionalJsonState(props.after, "after"),
        });
    }

    static restore(props: DomainEventProps): DomainEvent {
        return DomainEvent.create(props);
    }
}
