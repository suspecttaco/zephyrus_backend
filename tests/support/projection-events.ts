import { DomainEventType } from "../../src/domain/domain-event-types.js";
import type { JsonObject, StoredDomainEvent } from "../../src/domain/entities/domain-event.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import { GROUP, uid } from "../contracts/household-projection-contract.js";
import { makeEvent } from "./domain-events.js";

// Un override undefined quita la clave: JSON plano no admite undefined y asi se prueba el campo ausente.
function plain(state: Record<string, unknown>): JsonObject {
    return Object.fromEntries(Object.entries(state).filter(([, value]) => value !== undefined)) as JsonObject;
}

export function expenseState(overrides: Record<string, unknown> = {}): JsonObject {
    return plain({
        id: uid(10),
        groupId: GROUP,
        paidBy: uid(200),
        categoryId: uid(100),
        description: "Compra privada",
        notes: "nota privada",
        amountInCents: 1000,
        date: "2026-11-10T12:00:00.000Z",
        createdAt: "2026-11-10T12:00:00.000Z",
        updatedAt: "2026-11-10T12:00:00.000Z",
        deletedAt: null,
        ...overrides,
    });
}

export function settlementState(overrides: Record<string, unknown> = {}): JsonObject {
    return plain({
        id: uid(20),
        groupId: GROUP,
        fromUserId: uid(200),
        toUserId: uid(201),
        amountInCents: 500,
        status: SettlementStatus.CALCULATED_PENDING,
        notes: null,
        paidAt: null,
        verifiedAt: null,
        createdAt: "2026-11-10T12:00:00.000Z",
        updatedAt: "2026-11-10T12:00:00.000Z",
        deletedAt: null,
        ...overrides,
    });
}

export const EXPENSE_UPSERT_TYPES = [DomainEventType.EXPENSE_CREATED, DomainEventType.EXPENSE_UPDATED] as const;
export const SETTLEMENT_UPSERT_TYPES = [
    DomainEventType.SETTLEMENT_CREATED,
    DomainEventType.SETTLEMENT_UPDATED,
    DomainEventType.SETTLEMENT_STATUS_CHANGED,
    DomainEventType.SETTLEMENT_SETTLED,
] as const;

// Un evento de gasto o liquidacion del hogar con el estado en la clave que le corresponde por tipo.
export function stored(
    sequence: number,
    type: DomainEventType,
    state: JsonObject | null,
    groupId: string | null = GROUP,
): StoredDomainEvent {
    const isDelete = type === DomainEventType.EXPENSE_DELETED || type === DomainEventType.SETTLEMENT_DELETED;
    const event = makeEvent({
        type,
        groupId,
        before: isDelete ? state : null,
        after: isDelete ? null : state,
    });
    return { sequence, event };
}
