import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GROUP, uid } from "./contracts/household-projection-contract.js";
import { createMemoryRepositories } from "./helpers.js";
import {
    appendExpense,
    appendSettlement,
    countingUnitOfWork,
    gate,
    recordingEvents,
} from "./support/projection-log.js";

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const bus = new DomainEventBus();
    const unitOfWork = countingUnitOfWork(repos.unitOfWork);
    const events = recordingEvents(repos.eventRepository);
    const runner = new HouseholdProjectionRunner({
        events,
        projection: repos.householdProjectionRepository,
        unitOfWork,
    });
    bus.subscribe(runner);
    return { repos, bus, runner, unitOfWork, events };
}

const summary = (repos: ReturnType<typeof world>["repos"]) => repos.householdProjectionRepository.summarize(GROUP, {});

void test("R5: una rafaga de despertares se coalesce en una ejecucion en curso mas, a lo sumo, una pendiente", async () => {
    const { repos, bus, runner, unitOfWork } = world();
    const first = await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    for (let index = 0; index < 50; index += 1) bus.dispatch(first);
    await runner.idle();
    // Primera puesta al dia: un lote con el evento y uno vacio; segunda (la pendiente): solo uno vacio.
    assert.equal(unitOfWork.runs, 3);
    assert.equal((await summary(repos)).expenses.totalInCents, 100);
});

void test("R5: handle no espera, nunca lanza y no aplica el evento recibido", async () => {
    const { repos, runner } = world();
    const stored = await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    runner.handle(stored);
    assert.equal((await summary(repos)).expenses.count, 0);
    await runner.idle();
    assert.equal((await summary(repos)).expenses.count, 1);
});

void test("R5: dos catchUp simultaneos se serializan y no cuentan dos veces", async () => {
    const { repos, runner, unitOfWork } = world();
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    await appendExpense(repos, { id: uid(11), amountInCents: 50 });
    const [a, b] = await Promise.all([runner.catchUp(), runner.catchUp()]);
    assert.equal(unitOfWork.maxConcurrent, 1);
    assert.equal(a.applied + b.applied, 2);
    assert.equal(Math.max(a.applied, b.applied), 2);
    assert.equal((await summary(repos)).expenses.totalInCents, 150);
    assert.equal((await summary(repos)).expenses.count, 2);
});

void test("R5: un dispatch duplicado del mismo evento no produce doble conteo", async () => {
    const { repos, bus, runner } = world();
    const stored = await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    bus.dispatch(stored);
    bus.dispatch(stored);
    await runner.idle();
    bus.dispatch(stored);
    await runner.idle();
    const { expenses } = await summary(repos);
    assert.equal(expenses.count, 1);
    assert.equal(expenses.totalInCents, 100);
});

void test("R5: un evento nuevo llegado antes que uno anterior converge al orden del log", async () => {
    const { repos, bus, runner } = world();
    const older = await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    const newer = await appendExpense(repos, { id: uid(10), amountInCents: 900 }, DomainEventType.EXPENSE_UPDATED);
    bus.dispatch(newer);
    bus.dispatch(older);
    await runner.idle();
    const { expenses } = await summary(repos);
    assert.equal(expenses.count, 1);
    assert.equal(expenses.totalInCents, 900);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), newer.sequence);
});

void test("R5: una entrega perdida se recupera con el siguiente despertar, incluso de otro evento", async () => {
    const { repos, bus, runner } = world();
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    const second = await appendSettlement(repos, { id: uid(20), amountInCents: 30 });
    bus.dispatch(second);
    await runner.idle();
    const { expenses, settlements } = await summary(repos);
    assert.equal(expenses.count, 1);
    assert.equal(settlements.pendingInCents, 30);
});

void test("R5: un despertar durante una ejecucion en curso queda pendiente y se atiende tras ella", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const hold = gate();
    let held = false;
    const slow = {
        append: repos.eventRepository.append.bind(repos.eventRepository),
        search: repos.eventRepository.search.bind(repos.eventRepository),
        eraseActor: () => Promise.resolve(),
        readAfter: async (sequence: number, limit: number) => {
            if (!held) {
                held = true;
                await hold.wait;
            }
            return repos.eventRepository.readAfter(sequence, limit);
        },
    };
    const runner = new HouseholdProjectionRunner({
        events: slow,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
    });
    const first = await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    runner.handle(first);
    await Promise.resolve();
    const late = await appendExpense(repos, { id: uid(11), amountInCents: 5 });
    runner.handle(late);
    hold.release();
    await runner.idle();
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 2);
});

void test("R5: escrituras concurrentes por la app real convergen a un resumen exacto", async () => {
    const { repos, bus, runner } = world();
    const stored = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
            repos.unitOfWork.run(() => appendExpense(repos, { id: uid(300 + index), amountInCents: index + 1 })),
        ),
    );
    for (const event of stored) bus.dispatch(event);
    await runner.idle();
    const { expenses } = await summary(repos);
    assert.equal(expenses.count, 20);
    assert.equal(expenses.totalInCents, 210);
});
