import { test } from "node:test";
import assert from "node:assert/strict";
import { projectEvent } from "../src/application/projections/household-summary-projector.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { InMemoryHouseholdProjectionRepository } from "../src/infrastructure/memory/in-memory-household-projection-repository.js";
import { GROUP, uid } from "./contracts/household-projection-contract.js";
import { expenseState, settlementState, stored } from "./support/projection-events.js";

const created = stored(1, DomainEventType.EXPENSE_CREATED, expenseState({ amountInCents: 300 }));
const updated = stored(2, DomainEventType.EXPENSE_UPDATED, expenseState({ amountInCents: 450 }));
const deleted = stored(3, DomainEventType.EXPENSE_DELETED, expenseState({ amountInCents: 450 }));
const settlementCreated = stored(4, DomainEventType.SETTLEMENT_CREATED, settlementState());
const settlementNotified = stored(
    5,
    DomainEventType.SETTLEMENT_STATUS_CHANGED,
    settlementState({ status: SettlementStatus.NOTIFIED }),
);

async function apply(repo: InMemoryHouseholdProjectionRepository, events: StoredDomainEvent[]): Promise<void> {
    for (const event of events) await projectEvent(event, repo);
}

const summary = (repo: InMemoryHouseholdProjectionRepository) => repo.summarize(GROUP, {});

void test("R3: aplicar dos veces el mismo evento deja el mismo estado que aplicarlo una vez", async () => {
    const once = new InMemoryHouseholdProjectionRepository();
    const twice = new InMemoryHouseholdProjectionRepository();
    await apply(once, [created, settlementCreated]);
    await apply(twice, [created, created, settlementCreated, settlementCreated]);
    assert.deepEqual(await summary(twice), await summary(once));
    assert.equal((await summary(twice)).expenses.count, 1);
    assert.equal((await summary(twice)).settlements.pendingCount, 1);
});

void test("R3: aplicar dos veces el mismo lote deja el mismo estado y no cuenta dos veces", async () => {
    const batch = [created, updated, settlementCreated, settlementNotified];
    const once = new InMemoryHouseholdProjectionRepository();
    const twice = new InMemoryHouseholdProjectionRepository();
    await apply(once, batch);
    await apply(twice, [...batch, ...batch]);
    assert.deepEqual(await summary(twice), await summary(once));
    assert.equal((await summary(twice)).expenses.totalInCents, 450);
    assert.equal((await summary(twice)).settlements.byStatus[1].count, 1);
});

void test("R3: un orden invertido converge al mismo estado que el orden del log", async () => {
    const inOrder = new InMemoryHouseholdProjectionRepository();
    const reversed = new InMemoryHouseholdProjectionRepository();
    const batch = [created, updated, settlementCreated, settlementNotified];
    await apply(inOrder, batch);
    await apply(reversed, [...batch].reverse());
    assert.deepEqual(await summary(reversed), await summary(inOrder));
    assert.equal((await summary(reversed)).expenses.totalInCents, 450);
    assert.equal((await summary(reversed)).settlements.byStatus[1].count, 1);
});

void test("R3: un evento viejo tras un borrado no resucita el gasto ni revierte la liquidacion", async () => {
    const repo = new InMemoryHouseholdProjectionRepository();
    await apply(repo, [created, updated, deleted, created, updated]);
    assert.equal((await summary(repo)).expenses.count, 0);
    await apply(repo, [settlementNotified, settlementCreated]);
    const { settlements } = await summary(repo);
    assert.equal(settlements.byStatus[0].count, 0);
    assert.equal(settlements.byStatus[1].count, 1);
});

void test("R3: un id de otro gasto no se ve afectado por la guarda de uno ajeno", async () => {
    const repo = new InMemoryHouseholdProjectionRepository();
    const other = stored(1, DomainEventType.EXPENSE_CREATED, expenseState({ id: uid(11), amountInCents: 5 }));
    await apply(repo, [deleted, other]);
    assert.equal((await summary(repo)).expenses.totalInCents, 5);
});

void test("R3: el checkpoint no retrocede", async () => {
    const repo = new InMemoryHouseholdProjectionRepository();
    await repo.advanceCheckpoint(10);
    await repo.advanceCheckpoint(4);
    assert.equal(await repo.checkpoint(), 10);
    await repo.reset();
    assert.equal(await repo.checkpoint(), 0);
    await repo.advanceCheckpoint(4);
    assert.equal(await repo.checkpoint(), 4);
});
