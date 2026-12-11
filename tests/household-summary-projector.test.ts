import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { SettlementStatus } from "../src/domain/enums.js";
import type {
    IHouseholdProjectionRepository,
    ProjectedExpense,
    ProjectedSettlement,
} from "../src/domain/repositories/household-projection-repository.js";
import {
    PROJECTION_NAME,
    ProjectionDecodeError,
    isProjectedType,
    projectEvent,
} from "../src/application/projections/household-summary-projector.js";
import { GROUP, OTHER_GROUP, uid } from "./contracts/household-projection-contract.js";
import { makeEvent } from "./support/domain-events.js";
import { expenseState, settlementState, stored } from "./support/projection-events.js";

interface Call {
    kind: "expense" | "settlement";
    state: ProjectedExpense | ProjectedSettlement;
    sequence: number;
}

function spy(): { repo: IHouseholdProjectionRepository; calls: Call[] } {
    const calls: Call[] = [];
    const repo: IHouseholdProjectionRepository = {
        checkpoint: () => Promise.resolve(0),
        lockCheckpoint: () => Promise.resolve(0),
        advanceCheckpoint: () => Promise.resolve(),
        upsertExpense: (state, sequence) => {
            calls.push({ kind: "expense", state, sequence });
            return Promise.resolve();
        },
        upsertSettlement: (state, sequence) => {
            calls.push({ kind: "settlement", state, sequence });
            return Promise.resolve();
        },
        summarize: () => Promise.reject(new Error("no se usa")),
        reset: () => Promise.resolve(),
    };
    return { repo, calls };
}

const EXPENSE_EFFECT: Partial<Record<DomainEventType, boolean>> = {
    [DomainEventType.EXPENSE_CREATED]: false,
    [DomainEventType.EXPENSE_UPDATED]: false,
    [DomainEventType.EXPENSE_DELETED]: true,
};
const SETTLEMENT_EFFECT: Partial<Record<DomainEventType, boolean>> = {
    [DomainEventType.SETTLEMENT_CREATED]: false,
    [DomainEventType.SETTLEMENT_UPDATED]: false,
    [DomainEventType.SETTLEMENT_STATUS_CHANGED]: false,
    [DomainEventType.SETTLEMENT_SETTLED]: false,
    [DomainEventType.SETTLEMENT_DELETED]: true,
};

void test("R2: de los 52 tipos del catalogo proyectan 3 de gasto y 5 de liquidacion, y los otros 44 no tocan nada", async () => {
    const types = Object.values(DomainEventType);
    assert.equal(types.length, 52);
    let projected = 0;
    let ignored = 0;
    for (const type of types) {
        const { repo, calls } = spy();
        const expenseEffect = EXPENSE_EFFECT[type];
        const settlementEffect = SETTLEMENT_EFFECT[type];
        const deleteLike = expenseEffect ?? settlementEffect ?? false;
        const state = type.startsWith("settlement.") ? settlementState() : expenseState();
        const event = makeEvent({
            type,
            groupId: GROUP,
            before: deleteLike ? state : { id: "x" },
            after: deleteLike ? null : state,
        });
        await projectEvent({ sequence: 7, event }, repo);
        if (expenseEffect !== undefined) {
            projected += 1;
            assert.equal(calls.length, 1, type);
            assert.equal(calls[0].kind, "expense", type);
            assert.equal(calls[0].sequence, 7, type);
            assert.equal(calls[0].state.deleted, expenseEffect, type);
            assert.equal(isProjectedType(type), true, type);
        } else if (settlementEffect !== undefined) {
            projected += 1;
            assert.equal(calls.length, 1, type);
            assert.equal(calls[0].kind, "settlement", type);
            assert.equal(calls[0].state.deleted, settlementEffect, type);
            assert.equal(isProjectedType(type), true, type);
        } else {
            ignored += 1;
            assert.deepEqual(calls, [], type);
            assert.equal(isProjectedType(type), false, type);
        }
    }
    assert.equal(projected, 8);
    assert.equal(ignored, 44);
});

void test("R2: un gasto creado proyecta solo id, hogar, categoria, pagador, monto, fecha y borrado, sin texto libre", async () => {
    const { repo, calls } = spy();
    await projectEvent(stored(3, DomainEventType.EXPENSE_CREATED, expenseState()), repo);
    assert.deepEqual(calls[0].state, {
        id: uid(10),
        groupId: GROUP,
        categoryId: uid(100),
        paidBy: uid(200),
        amountInCents: 1000,
        date: new Date("2026-11-10T12:00:00.000Z"),
        deleted: false,
    });
    assert.doesNotMatch(JSON.stringify(calls), /privada/);
});

void test("R2: un gasto borrado proyecta desde before con deleted = true y la sequence del evento", async () => {
    const { repo, calls } = spy();
    await projectEvent(stored(9, DomainEventType.EXPENSE_DELETED, expenseState({ amountInCents: 321 })), repo);
    assert.equal(calls[0].state.deleted, true);
    assert.equal(calls[0].state.amountInCents, 321);
    assert.equal(calls[0].sequence, 9);
});

void test("R2: una liquidacion proyecta de, a, monto y estado de after y una borrada de before", async () => {
    const { repo, calls } = spy();
    await projectEvent(
        stored(4, DomainEventType.SETTLEMENT_STATUS_CHANGED, settlementState({ status: SettlementStatus.NOTIFIED })),
        repo,
    );
    await projectEvent(stored(5, DomainEventType.SETTLEMENT_DELETED, settlementState()), repo);
    assert.deepEqual(calls[0].state, {
        id: uid(20),
        groupId: GROUP,
        fromUserId: uid(200),
        toUserId: uid(201),
        amountInCents: 500,
        status: SettlementStatus.NOTIFIED,
        deleted: false,
    });
    assert.equal(calls[1].state.deleted, true);
});

void test("R2: un evento de gasto o liquidacion con groupId nulo se ignora sin error ni escritura", async () => {
    const { repo, calls } = spy();
    await projectEvent(stored(1, DomainEventType.EXPENSE_CREATED, expenseState(), null), repo);
    await projectEvent(stored(2, DomainEventType.SETTLEMENT_CREATED, settlementState(), null), repo);
    assert.deepEqual(calls, []);
});

async function decodeFailure(
    type: DomainEventType,
    state: Parameters<typeof stored>[2],
    groupId: string | null = GROUP,
): Promise<ProjectionDecodeError> {
    const { repo, calls } = spy();
    const error = await projectEvent(stored(42, type, state, groupId), repo).then(
        () => undefined,
        (reason: unknown) => reason,
    );
    assert.ok(error instanceof ProjectionDecodeError, `${type} ${JSON.stringify(state)}`);
    assert.deepEqual(calls, []);
    return error;
}

void test("R2: un after o before ausente lanza ProjectionDecodeError con secuencia y tipo, sin estado", async () => {
    const error = await decodeFailure(DomainEventType.EXPENSE_CREATED, null);
    assert.equal(error.sequence, 42);
    assert.equal(error.type, "expense.created");
    assert.match(error.message, /42/);
    await decodeFailure(DomainEventType.EXPENSE_DELETED, null);
    await decodeFailure(DomainEventType.SETTLEMENT_SETTLED, null);
});

void test("R2: un campo mal formado lanza ProjectionDecodeError y el mensaje nunca incluye el estado", async () => {
    const bad: [string, unknown][] = [
        ["id", "no-uuid"],
        ["id", 5],
        ["groupId", undefined],
        ["categoryId", "no-uuid"],
        ["paidBy", null],
        ["amountInCents", "1000"],
        ["amountInCents", 10.5],
        ["amountInCents", -1],
        ["amountInCents", 0],
        ["amountInCents", 2 ** 60],
        ["date", "no es fecha"],
        ["date", 12345],
    ];
    for (const [key, value] of bad) {
        const error = await decodeFailure(DomainEventType.EXPENSE_CREATED, expenseState({ [key]: value }));
        assert.doesNotMatch(error.message, /privada|1000/);
    }
    const badSettlement: [string, unknown][] = [
        ["fromUserId", "no-uuid"],
        ["toUserId", undefined],
        ["amountInCents", 0],
        ["status", "UNKNOWN"],
        ["status", 3],
        ["status", "notified"],
    ];
    for (const [key, value] of badSettlement) {
        await decodeFailure(DomainEventType.SETTLEMENT_CREATED, settlementState({ [key]: value }));
    }
});

void test("R2: un estado de otro hogar que el del evento lanza ProjectionDecodeError", async () => {
    await decodeFailure(DomainEventType.EXPENSE_UPDATED, expenseState({ groupId: OTHER_GROUP }));
    await decodeFailure(DomainEventType.SETTLEMENT_UPDATED, settlementState({ groupId: OTHER_GROUP }));
    await decodeFailure(DomainEventType.EXPENSE_DELETED, expenseState({ groupId: OTHER_GROUP }));
});

void test("R2: los UUID del estado se normalizan a minusculas", async () => {
    const { repo, calls } = spy();
    await projectEvent(
        stored(
            1,
            DomainEventType.EXPENSE_CREATED,
            expenseState({ id: uid(10).toUpperCase(), paidBy: uid(200).toUpperCase() }),
        ),
        repo,
    );
    assert.equal(calls[0].state.id, uid(10));
});

void test("R2: el nombre de la proyeccion es household_summary", () => {
    assert.equal(PROJECTION_NAME, "household_summary");
});
