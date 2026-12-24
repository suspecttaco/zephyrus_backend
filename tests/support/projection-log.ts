import { DomainEventType } from "../../src/domain/domain-event-types.js";
import type { JsonObject, StoredDomainEvent } from "../../src/domain/entities/domain-event.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { IHouseholdProjectionRepository } from "../../src/domain/repositories/household-projection-repository.js";
import { GROUP } from "../contracts/household-projection-contract.js";
import type { MemoryRepositories } from "../helpers.js";
import { makeEvent } from "./domain-events.js";
import { expenseState, settlementState } from "./projection-events.js";

const DELETE_TYPES: readonly string[] = [DomainEventType.EXPENSE_DELETED, DomainEventType.SETTLEMENT_DELETED];

export function appendState(
    repos: Pick<MemoryRepositories, "eventRepository">,
    type: DomainEventType,
    state: JsonObject | null,
    groupId: string | null = GROUP,
): Promise<StoredDomainEvent> {
    const isDelete = DELETE_TYPES.includes(type);
    return repos.eventRepository.append(
        makeEvent({ type, groupId, before: isDelete ? state : null, after: isDelete ? null : state }),
    );
}

const groupOf = (overrides: Record<string, unknown>): string =>
    typeof overrides.groupId === "string" ? overrides.groupId : GROUP;

export const appendExpense = (
    repos: Pick<MemoryRepositories, "eventRepository">,
    overrides: Record<string, unknown> = {},
    type: DomainEventType = DomainEventType.EXPENSE_CREATED,
) => appendState(repos, type, expenseState(overrides), groupOf(overrides));

export const appendSettlement = (
    repos: Pick<MemoryRepositories, "eventRepository">,
    overrides: Record<string, unknown> = {},
    type: DomainEventType = DomainEventType.SETTLEMENT_CREATED,
) => appendState(repos, type, settlementState(overrides), groupOf(overrides));

// Un evento sin efecto en la proyeccion (cuenta personal, sin hogar).
export const appendIgnored = (repos: Pick<MemoryRepositories, "eventRepository">) =>
    appendState(repos, DomainEventType.ACCOUNT_CREATED, { id: "x" }, null);

export interface CountingUnitOfWork extends UnitOfWork {
    runs: number;
    maxConcurrent: number;
}

export function countingUnitOfWork(inner: UnitOfWork): CountingUnitOfWork {
    let running = 0;
    const counting: CountingUnitOfWork = {
        runs: 0,
        maxConcurrent: 0,
        async run<T>(operation: () => Promise<T>): Promise<T> {
            counting.runs += 1;
            running += 1;
            counting.maxConcurrent = Math.max(counting.maxConcurrent, running);
            try {
                return await inner.run(operation);
            } finally {
                running -= 1;
            }
        },
        afterCommit: (hook) => {
            inner.afterCommit?.(hook);
        },
    };
    return counting;
}

export interface FailingProjection extends IHouseholdProjectionRepository {
    upserts: number;
    failAtUpsert: number | null;
    failAdvance: boolean;
}

// Delegante que falla en el n-esimo upsert (contando desde 1) o al avanzar el checkpoint.
export function failingProjection(inner: IHouseholdProjectionRepository): FailingProjection {
    const wrapper: FailingProjection = {
        upserts: 0,
        failAtUpsert: null,
        failAdvance: false,
        checkpoint: () => inner.checkpoint(),
        lockCheckpoint: () => inner.lockCheckpoint(),
        advanceCheckpoint: (sequence) =>
            wrapper.failAdvance ? Promise.reject(new Error("disk is full")) : inner.advanceCheckpoint(sequence),
        upsertExpense: (state, sequence) => {
            wrapper.upserts += 1;
            return wrapper.upserts === wrapper.failAtUpsert
                ? Promise.reject(new Error("disk is full"))
                : inner.upsertExpense(state, sequence);
        },
        upsertSettlement: (state, sequence) => {
            wrapper.upserts += 1;
            return wrapper.upserts === wrapper.failAtUpsert
                ? Promise.reject(new Error("disk is full"))
                : inner.upsertSettlement(state, sequence);
        },
        summarize: (groupId, filter) => inner.summarize(groupId, filter),
        reset: () => inner.reset(),
    };
    return wrapper;
}

export interface RecordingEvents extends IEventRepository {
    reads: number[];
}

export function recordingEvents(inner: IEventRepository): RecordingEvents {
    const reads: number[] = [];
    return {
        reads,
        append: (event) => inner.append(event),
        search: (query) => inner.search(query),
        eraseActor: (userId) => inner.eraseActor(userId),
        readAfter: (sequence, limit) => {
            reads.push(sequence);
            return inner.readAfter(sequence, limit);
        },
    };
}

export function gate(): { wait: Promise<void>; release: () => void } {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { wait, release };
}

// Delegante que reemplaza solo los metodos indicados (una clase no se puede copiar con spread).
export function wrapProjection(
    inner: IHouseholdProjectionRepository,
    overrides: Partial<IHouseholdProjectionRepository>,
): IHouseholdProjectionRepository {
    return {
        checkpoint: () => inner.checkpoint(),
        lockCheckpoint: () => inner.lockCheckpoint(),
        advanceCheckpoint: (sequence) => inner.advanceCheckpoint(sequence),
        upsertExpense: (state, sequence) => inner.upsertExpense(state, sequence),
        upsertSettlement: (state, sequence) => inner.upsertSettlement(state, sequence),
        summarize: (groupId, filter) => inner.summarize(groupId, filter),
        reset: () => inner.reset(),
        ...overrides,
    };
}
