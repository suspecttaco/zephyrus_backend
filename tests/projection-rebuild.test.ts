import { test } from "node:test";
import assert from "node:assert/strict";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GROUP, expense, settlement, uid } from "./contracts/household-projection-contract.js";
import { createMemoryRepositories } from "./helpers.js";
import { appendExpense, appendIgnored, appendSettlement, failingProjection, gate } from "./support/projection-log.js";

function world(batchSize = 200) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
        batchSize,
    });
    return { repos, runner };
}

type Repos = ReturnType<typeof world>["repos"];

const summary = (repos: Repos) => repos.householdProjectionRepository.summarize(GROUP, {});

async function seed(repos: Repos): Promise<void> {
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    await appendExpense(repos, { id: uid(11), amountInCents: 250, categoryId: uid(101) });
    await appendIgnored(repos);
    await appendSettlement(repos, { id: uid(20), amountInCents: 40 });
    await appendExpense(repos, { id: uid(10), amountInCents: 130 }, DomainEventType.EXPENSE_UPDATED);
    await appendExpense(
        repos,
        { id: uid(11), amountInCents: 250, categoryId: uid(101) },
        DomainEventType.EXPENSE_DELETED,
    );
}

for (const batchSize of [1, 2, 200]) {
    void test(`R7: el estado reconstruido es identico al incremental sobre el mismo log (lotes de ${String(batchSize)})`, async () => {
        const { repos, runner } = world(batchSize);
        await seed(repos);
        await runner.catchUp();
        const incremental = await summary(repos);
        const checkpoint = await repos.householdProjectionRepository.checkpoint();
        const rebuilt = await runner.rebuild();
        assert.deepEqual(await summary(repos), incremental);
        assert.deepEqual(rebuilt, { applied: 6, checkpoint });
        assert.equal(await repos.householdProjectionRepository.checkpoint(), checkpoint);
        assert.equal(incremental.expenses.count, 1);
        assert.equal(incremental.expenses.totalInCents, 130);
    });
}

void test("R7: reconstruir con las tablas vacias aplica todo el log", async () => {
    const { repos, runner } = world();
    await seed(repos);
    assert.deepEqual(await runner.rebuild(), { applied: 6, checkpoint: 6 });
    assert.equal((await summary(repos)).expenses.totalInCents, 130);
});

void test("R7: reconstruir con filas desfasadas descarta las que el log no respalda", async () => {
    const { repos, runner } = world();
    await seed(repos);
    await runner.catchUp();
    const projection = repos.householdProjectionRepository;
    await projection.upsertExpense(expense({ id: uid(99), amountInCents: 999_999 }), 500);
    await projection.upsertSettlement(settlement({ id: uid(98), amountInCents: 888 }), 500);
    await projection.upsertExpense(expense({ id: uid(10), amountInCents: 1 }), 600);
    assert.notEqual((await summary(repos)).expenses.totalInCents, 130);
    await runner.rebuild();
    const after = await summary(repos);
    assert.equal(after.expenses.count, 1);
    assert.equal(after.expenses.totalInCents, 130);
    assert.equal(after.settlements.pendingInCents, 40);
});

void test("R7: con el checkpoint por delante del log (log vaciado y reiniciado) catchUp ignora lo nuevo y rebuild lo recupera", async () => {
    const { repos, runner } = world();
    const projection = repos.householdProjectionRepository;
    await projection.advanceCheckpoint(1000);
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    assert.deepEqual(await runner.catchUp(), { applied: 0, checkpoint: 1000 });
    assert.equal((await summary(repos)).expenses.count, 0);
    assert.deepEqual(await runner.rebuild(), { applied: 1, checkpoint: 1 });
    assert.equal((await summary(repos)).expenses.totalInCents, 100);
    await appendExpense(repos, { id: uid(11), amountInCents: 5 });
    await runner.catchUp();
    assert.equal((await summary(repos)).expenses.count, 2);
});

void test("R7: con el log vacio la reconstruccion deja la proyeccion vacia con checkpoint 0", async () => {
    const { repos, runner } = world();
    const projection = repos.householdProjectionRepository;
    await projection.upsertExpense(expense({ id: uid(10) }), 3);
    await projection.advanceCheckpoint(3);
    assert.deepEqual(await runner.rebuild(), { applied: 0, checkpoint: 0 });
    assert.equal(await projection.checkpoint(), 0);
    assert.equal((await summary(repos)).expenses.count, 0);
});

void test("R7: un lector concurrente ve el estado previo completo durante la reconstruccion y el nuevo completo despues", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const hold = gate();
    let reads = 0;
    const events = {
        append: repos.eventRepository.append.bind(repos.eventRepository),
        search: repos.eventRepository.search.bind(repos.eventRepository),
        eraseActor: () => Promise.resolve(),
        readAfter: async (sequence: number, limit: number) => {
            reads += 1;
            if (reads === 2) await hold.wait;
            return repos.eventRepository.readAfter(sequence, limit);
        },
    };
    const runner = new HouseholdProjectionRunner({
        events,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
        batchSize: 1,
    });
    await seed(repos);
    const projection = repos.householdProjectionRepository;
    await projection.upsertExpense(expense({ id: uid(77), amountInCents: 4242 }), 900);
    await projection.advanceCheckpoint(900);
    const before = await summary(repos);
    assert.equal(before.expenses.totalInCents, 4242);

    const rebuilding = runner.rebuild();
    for (let attempt = 0; attempt < 20 && reads < 2; attempt += 1)
        await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.deepEqual(await summary(repos), before);
    assert.equal(await projection.checkpoint(), 900);
    hold.release();
    await rebuilding;
    const after = await summary(repos);
    assert.equal(after.expenses.totalInCents, 130);
    assert.equal(await projection.checkpoint(), 6);
});

void test("R7: una reconstruccion que falla revierte todo y deja intacto el estado previo", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seed(repos);
    const projection = failingProjection(repos.householdProjectionRepository);
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection,
        unitOfWork: repos.unitOfWork,
        log: () => undefined,
    });
    await runner.catchUp();
    const before = await summary(repos);
    projection.upserts = 0;
    projection.failAtUpsert = 3;
    await assert.rejects(() => runner.rebuild(), /disk is full/);
    assert.deepEqual(await summary(repos), before);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 6);
});

void test("R7: rebuild se serializa con catchUp y con otro rebuild", async () => {
    const { repos, runner } = world();
    await seed(repos);
    await Promise.all([runner.catchUp(), runner.rebuild(), runner.rebuild(), runner.catchUp()]);
    assert.equal((await summary(repos)).expenses.totalInCents, 130);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 6);
});
