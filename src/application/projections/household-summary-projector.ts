import { DomainEventType } from "../../domain/domain-event-types.js";
import type { JsonObject, StoredDomainEvent } from "../../domain/entities/domain-event.js";
import { SettlementStatus } from "../../domain/enums.js";
import { isUuid } from "../../domain/identifiers.js";
import type {
    IHouseholdProjectionRepository,
    ProjectedExpense,
    ProjectedSettlement,
} from "../../domain/repositories/household-projection-repository.js";

export const PROJECTION_NAME = "household_summary";

// El mensaje lleva solo la secuencia y el tipo: nunca el estado del evento.
export class ProjectionDecodeError extends Error {
    constructor(
        readonly sequence: number,
        readonly type: string,
    ) {
        super(`event ${String(sequence)} (${type}) cannot be decoded`);
        this.name = "ProjectionDecodeError";
    }
}

type Action =
    | { kind: "expense"; source: "after" | "before"; deleted: boolean }
    | { kind: "settlement"; source: "after" | "before"; deleted: boolean };

const ACTIONS: Readonly<Partial<Record<DomainEventType, Action>>> = {
    [DomainEventType.EXPENSE_CREATED]: { kind: "expense", source: "after", deleted: false },
    [DomainEventType.EXPENSE_UPDATED]: { kind: "expense", source: "after", deleted: false },
    [DomainEventType.EXPENSE_DELETED]: { kind: "expense", source: "before", deleted: true },
    [DomainEventType.SETTLEMENT_CREATED]: { kind: "settlement", source: "after", deleted: false },
    [DomainEventType.SETTLEMENT_UPDATED]: { kind: "settlement", source: "after", deleted: false },
    [DomainEventType.SETTLEMENT_STATUS_CHANGED]: { kind: "settlement", source: "after", deleted: false },
    [DomainEventType.SETTLEMENT_SETTLED]: { kind: "settlement", source: "after", deleted: false },
    [DomainEventType.SETTLEMENT_DELETED]: { kind: "settlement", source: "before", deleted: true },
};

export function isProjectedType(type: DomainEventType): boolean {
    return Object.hasOwn(ACTIONS, type);
}

function uuid(state: JsonObject, key: string, fail: () => never): string {
    const value = state[key];
    if (typeof value !== "string" || !isUuid(value)) return fail();
    return value.toLowerCase();
}

function cents(state: JsonObject, key: string, fail: () => never): number {
    const value = state[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return fail();
    return value;
}

function date(state: JsonObject, key: string, fail: () => never): Date {
    const value = state[key];
    if (typeof value !== "string") return fail();
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return fail();
    return parsed;
}

function status(state: JsonObject, key: string, fail: () => never): SettlementStatus {
    const value = state[key];
    const match = Object.values(SettlementStatus).find((candidate) => candidate === value);
    return match ?? fail();
}

// Un evento sin efecto (grupo nulo o tipo no proyectado) solo hace avanzar el checkpoint.
export async function projectEvent(stored: StoredDomainEvent, repo: IHouseholdProjectionRepository): Promise<void> {
    const { event, sequence } = stored;
    const action = ACTIONS[event.type];
    if (!action || event.groupId === null) return;

    const fail = (): never => {
        throw new ProjectionDecodeError(sequence, event.type);
    };
    const state = event[action.source];
    if (state === null) return fail();
    const groupId = uuid(state, "groupId", fail);
    if (groupId !== event.groupId) return fail();
    const id = uuid(state, "id", fail);

    if (action.kind === "expense") {
        const expense: ProjectedExpense = {
            id,
            groupId,
            categoryId: uuid(state, "categoryId", fail),
            paidBy: uuid(state, "paidBy", fail),
            amountInCents: cents(state, "amountInCents", fail),
            date: date(state, "date", fail),
            deleted: action.deleted,
        };
        await repo.upsertExpense(expense, sequence);
        return;
    }
    const settlement: ProjectedSettlement = {
        id,
        groupId,
        fromUserId: uuid(state, "fromUserId", fail),
        toUserId: uuid(state, "toUserId", fail),
        amountInCents: cents(state, "amountInCents", fail),
        status: status(state, "status", fail),
        deleted: action.deleted,
    };
    await repo.upsertSettlement(settlement, sequence);
}
