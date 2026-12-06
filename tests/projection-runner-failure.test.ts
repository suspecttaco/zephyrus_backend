import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { ProjectionDecodeError } from "../src/application/projections/household-summary-projector.js";
import type { ProjectionLogMeta } from "../src/application/projections/household-projection-runner.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GROUP, uid } from "./contracts/household-projection-contract.js";
import { createMemoryRepositories } from "./helpers.js";
import { appendExpense, appendState, failingProjection } from "./support/projection-log.js";
import type { FailingProjection } from "./support/projection-log.js";

interface LogLine {
    message: string;
    meta: ProjectionLogMeta;
}

function world(
    options: {
        batchSize?: number;
        intervalMs?: number;
        schedule?: (tick: () => void, ms: number) => { cancel(): void };
    } = {},
) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const projection: FailingProjection = failingProjection(repos.householdProjectionRepository);
    const logs: LogLine[] = [];
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection,
        unitOfWork: repos.unitOfWork,
        log: (message, meta) => logs.push({ message, meta }),
        ...options,
    });
    return { repos, projection, logs, runner };
}

const summary = (repos: ReturnType<typeof world>["repos"]) => repos.householdProjectionRepository.summarize(GROUP, {});

void test("R6: un lote que falla se revierte completo, se registra solo el tipo de fallo y la sequence y se conserva el checkpoint", async () => {
    const { repos, projection, logs, runner } = world();
    await appendExpense(repos, { id: uid(10), amountInCents: 12345, description: "secreto-uno" });
    await appendExpense(repos, { id: uid(11), amountInCents: 67890 });
    projection.failAtUpsert = 2;
    await assert.rejects(() => runner.catchUp(), /disk is full/);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    assert.equal((await summary(repos)).expenses.count, 0);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].meta.sequence, 1);
    assert.deepEqual(Object.keys(logs[0].meta), ["sequence"]);
    assert.doesNotMatch(JSON.stringify(logs), /12345|67890|secreto|disk is full|groupId|amountInCents/);
});

void test("R6: tras un fallo transitorio el siguiente despertar reintenta desde el checkpoint y converge", async () => {
    const { repos, projection, runner } = world();
    const bus = new DomainEventBus();
    bus.subscribe(runner);
    const stored = await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    projection.failAtUpsert = 1;
    bus.dispatch(stored);
    await runner.idle();
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    bus.dispatch(stored);
    await runner.idle();
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 1);
    assert.equal((await summary(repos)).expenses.totalInCents, 100);
});

void test("R6: un fallo al avanzar el checkpoint revierte tambien las filas del lote", async () => {
    const { repos, projection, runner } = world();
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    projection.failAdvance = true;
    await assert.rejects(() => runner.catchUp(), /disk is full/);
    assert.equal((await summary(repos)).expenses.count, 0);
    projection.failAdvance = false;
    await runner.catchUp();
    assert.equal((await summary(repos)).expenses.count, 1);
});

void test("R6: un evento corrupto detiene la proyeccion en ese punto sin saltarlo y el log no lleva el estado", async () => {
    const { repos, logs, runner } = world({ batchSize: 1 });
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    await appendState(repos, DomainEventType.EXPENSE_CREATED, null);
    await appendExpense(repos, { id: uid(12), amountInCents: 400 });
    await assert.rejects(
        () => runner.catchUp(),
        (error: unknown) => error instanceof ProjectionDecodeError && error.sequence === 2,
    );
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 1);
    assert.equal((await summary(repos)).expenses.totalInCents, 100);
    assert.deepEqual(logs[0].meta, { sequence: 2, type: "expense.created" });
    await assert.rejects(() => runner.catchUp(), ProjectionDecodeError);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 1);
    assert.equal((await repos.eventRepository.readAfter(1, 1)).length, 1);
});

void test("R6: un handle sobre una proyeccion rota no lanza ni deja una promesa rechazada sin atender", async () => {
    const { repos, projection, runner } = world();
    const stored = await appendExpense(repos, { id: uid(10) });
    projection.failAtUpsert = 1;
    assert.doesNotThrow(() => {
        runner.handle(stored);
    });
    await runner.idle();
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
});

void test("R6: el temporizador se programa con el intervalo inyectado, cada tick pone al dia y stop() lo cancela", async () => {
    const ticks: { fn: () => void; ms: number; cancelled: boolean }[] = [];
    const { repos, runner } = world({
        intervalMs: 30_000,
        schedule: (fn, ms) => {
            const entry = { fn, ms, cancelled: false };
            ticks.push(entry);
            return {
                cancel: () => {
                    entry.cancelled = true;
                },
            };
        },
    });
    runner.start();
    await runner.idle();
    assert.equal(ticks.length, 1);
    assert.equal(ticks[0].ms, 30_000);
    await appendExpense(repos, { id: uid(10), amountInCents: 5 });
    ticks[0].fn();
    await runner.idle();
    assert.equal((await summary(repos)).expenses.totalInCents, 5);
    await runner.stop();
    assert.equal(ticks[0].cancelled, true);
    await appendExpense(repos, { id: uid(11), amountInCents: 5 });
    ticks[0].fn();
    await runner.idle();
    assert.equal((await summary(repos)).expenses.count, 1);
});

void test("R6: start hace una puesta al dia inicial en segundo plano y un fallo no lanza", async () => {
    const { repos, projection, logs, runner } = world();
    await appendExpense(repos, { id: uid(10), amountInCents: 9 });
    projection.failAtUpsert = 1;
    assert.doesNotThrow(() => {
        runner.start();
    });
    await runner.idle();
    assert.equal(logs.length, 1);
    assert.equal((await summary(repos)).expenses.count, 0);
    await runner.stop();
});

void test("R6: sin intervalo no hay temporizador y start tras stop no reanuda", async () => {
    let scheduled = 0;
    const { repos, runner } = world({
        schedule: () => {
            scheduled += 1;
            return { cancel: () => undefined };
        },
    });
    await appendExpense(repos, { id: uid(10), amountInCents: 9 });
    runner.start();
    await runner.idle();
    assert.equal(scheduled, 0);
    assert.equal((await summary(repos)).expenses.count, 1);
    await runner.stop();
    await appendExpense(repos, { id: uid(11), amountInCents: 9 });
    runner.start();
    runner.handle((await repos.eventRepository.readAfter(0, 1))[0]);
    await runner.idle();
    assert.equal((await summary(repos)).expenses.count, 1);
});

void test("R6: stop espera la ejecucion en curso antes de resolver", async () => {
    const { repos, runner } = world();
    const stored = await appendExpense(repos, { id: uid(10), amountInCents: 9 });
    runner.handle(stored);
    let settled = false;
    const stopping = runner.stop().then(() => {
        settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, false);
    await stopping;
    assert.equal((await summary(repos)).expenses.count, 1);
});

void test("R6: el log por defecto usa console.error con solo secuencia y tipo de fallo", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const projection = failingProjection(repos.householdProjectionRepository);
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection,
        unitOfWork: repos.unitOfWork,
    });
    await appendExpense(repos, { id: uid(10), amountInCents: 31337 });
    projection.failAtUpsert = 1;
    const lines: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
        lines.push(args);
    };
    try {
        await assert.rejects(() => runner.catchUp());
    } finally {
        console.error = original;
    }
    assert.equal(lines.length, 1);
    assert.doesNotMatch(JSON.stringify(lines), /31337|disk is full/);
});
