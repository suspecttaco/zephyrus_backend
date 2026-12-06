import { test } from "node:test";
import assert from "node:assert/strict";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GROUP, uid } from "./contracts/household-projection-contract.js";
import { createMemoryRepositories } from "./helpers.js";
import {
    appendExpense,
    appendIgnored,
    appendSettlement,
    countingUnitOfWork,
    failingProjection,
    recordingEvents,
} from "./support/projection-log.js";

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const make = (overrides: Partial<ConstructorParameters<typeof HouseholdProjectionRunner>[0]> = {}) =>
        new HouseholdProjectionRunner({
            events: repos.eventRepository,
            projection: repos.householdProjectionRepository,
            unitOfWork: repos.unitOfWork,
            ...overrides,
        });
    return { repos, make };
}

async function seedFive(repos: ReturnType<typeof world>["repos"]): Promise<void> {
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    await appendExpense(repos, { id: uid(11), amountInCents: 200 });
    await appendIgnored(repos);
    await appendSettlement(repos, { id: uid(20), amountInCents: 40 });
    await appendExpense(repos, { id: uid(10), amountInCents: 150 }, DomainEventType.EXPENSE_UPDATED);
}

const EXPECTED_READS: Record<number, number[]> = { 1: [0, 1, 2, 3, 4, 5], 3: [0, 3, 5], 200: [0, 5] };

for (const batchSize of [1, 3, 200]) {
    void test(`R4: catchUp aplica el log en orden con lotes de ${String(batchSize)} y deja el checkpoint en el ultimo evento`, async () => {
        const { repos, make } = world();
        await seedFive(repos);
        const events = recordingEvents(repos.eventRepository);
        const runner = make({ events, batchSize });
        const result = await runner.catchUp();
        assert.deepEqual(result, { applied: 5, checkpoint: 5 });
        assert.equal(await repos.householdProjectionRepository.checkpoint(), 5);
        const summary = await repos.householdProjectionRepository.summarize(GROUP, {});
        assert.equal(summary.expenses.count, 2);
        assert.equal(summary.expenses.totalInCents, 350);
        assert.equal(summary.settlements.pendingInCents, 40);
        assert.deepEqual(events.reads, EXPECTED_READS[batchSize]);
    });
}

void test("R4: los eventos ignorados (sin hogar o sin efecto) avanzan el checkpoint sin tocar filas", async () => {
    const { repos, make } = world();
    await appendIgnored(repos);
    await appendIgnored(repos);
    const result = await make().catchUp();
    assert.deepEqual(result, { applied: 2, checkpoint: 2 });
    const summary = await repos.householdProjectionRepository.summarize(GROUP, {});
    assert.equal(summary.expenses.count, 0);
    assert.equal(summary.settlements.pendingCount, 0);
});

void test("R4: con el log vacio catchUp aplica 0 y deja el checkpoint en 0", async () => {
    const { repos, make } = world();
    assert.deepEqual(await make().catchUp(), { applied: 0, checkpoint: 0 });
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
});

void test("R4: un lote que falla a medias revierte filas y checkpoint y el siguiente intento reaplica desde el mismo punto", async () => {
    const { repos, make } = world();
    await seedFive(repos);
    const projection = failingProjection(repos.householdProjectionRepository);
    projection.failAtUpsert = 3;
    const logs: string[] = [];
    const runner = make({ projection, batchSize: 5, log: (message) => logs.push(message) });
    await assert.rejects(() => runner.catchUp(), /disk is full/);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 0);
    assert.equal(logs.length, 1);
    projection.failAtUpsert = null;
    assert.deepEqual(await runner.catchUp(), { applied: 5, checkpoint: 5 });
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.totalInCents, 350);
});

void test("R4: con lotes de 2 un fallo en el segundo lote conserva el primero y el checkpoint en su ultimo evento", async () => {
    const { repos, make } = world();
    await seedFive(repos);
    const projection = failingProjection(repos.householdProjectionRepository);
    projection.failAtUpsert = 3;
    const runner = make({ projection, batchSize: 2, log: () => undefined });
    await assert.rejects(() => runner.catchUp(), /disk is full/);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 2);
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 2);
});

void test("R4: tras un reinicio una nueva instancia sigue desde el checkpoint persistido sin reprocesar lo anterior", async () => {
    const { repos, make } = world();
    await seedFive(repos);
    await make().catchUp();
    await appendExpense(repos, { id: uid(12), amountInCents: 7 });
    const events = recordingEvents(repos.eventRepository);
    const projection = failingProjection(repos.householdProjectionRepository);
    const restarted = make({ events, projection });
    assert.deepEqual(await restarted.catchUp(), { applied: 1, checkpoint: 6 });
    assert.equal(events.reads[0], 5);
    assert.equal(projection.upserts, 1);
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.totalInCents, 357);
});

void test("R4: eventos grabados sin ningun suscriptor se recuperan con una puesta al dia posterior", async () => {
    const { repos, make } = world();
    await seedFive(repos);
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 0);
    await make().catchUp();
    const summary = await repos.householdProjectionRepository.summarize(GROUP, {});
    assert.equal(summary.expenses.count, 2);
    assert.equal(summary.settlements.pendingCount, 1);
});

void test("R4: cada lote corre en una sola unidad de trabajo, con una lectura final vacia", async () => {
    const { repos, make } = world();
    await seedFive(repos);
    const unitOfWork = countingUnitOfWork(repos.unitOfWork);
    await make({ unitOfWork, batchSize: 2 }).catchUp();
    assert.equal(unitOfWork.runs, 4);
});
