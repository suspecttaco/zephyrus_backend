import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder, noopDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import type { DomainEventDraft, TransactionalEventSink } from "../src/application/domain-event-recorder.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const NOW = new Date("2026-11-20T12:00:00.000Z");

function setup(options: { sinks?: TransactionalEventSink[]; ids?: () => string } = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const bus = new DomainEventBus();
    const delivered: StoredDomainEvent[] = [];
    bus.subscribe({ handle: (stored) => void delivered.push(stored) });
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus,
        clock: () => NOW,
        ...options,
    });
    return { repos, bus, delivered, recorder };
}

const draft = (overrides: Partial<DomainEventDraft> = {}): DomainEventDraft => ({
    type: DomainEventType.EXPENSE_CREATED,
    aggregateId: randomUUID(),
    groupId: randomUUID(),
    context: { ownerUserId: randomUUID(), ipAddress: "10.0.0.7" },
    payload: { amountInCents: 5 },
    after: { id: "x" },
    ...overrides,
});

const stored = async (repos: ReturnType<typeof setup>["repos"]) =>
    (await repos.eventRepository.readAfter(0, 100)).map((item) => item.event);

void test("R5: completa id, fecha, actor e IP desde el contexto, persiste y devuelve el evento", async () => {
    const id = randomUUID();
    const { repos, recorder } = setup({ ids: () => id });
    const input = draft();
    const event = await repos.unitOfWork.run(() => recorder.record(input));
    assert.equal(event.id, id);
    assert.equal(event.occurredAt.getTime(), NOW.getTime());
    assert.equal(event.actorId, input.context.ownerUserId);
    assert.equal(event.ipAddress, "10.0.0.7");
    assert.equal(event.aggregate, "expense");
    assert.equal(event.before, null);
    assert.deepEqual(event.after, { id: "x" });
    assert.deepEqual(
        (await stored(repos)).map((item) => item.id),
        [id],
    );
});

void test("R5: sin IP en el contexto (usuario demo) se registra null y el payload por defecto es {}", async () => {
    const { repos, recorder } = setup();
    const event = await recorder.record(
        draft({ context: { ownerUserId: randomUUID() }, payload: undefined, after: undefined }),
    );
    assert.equal(event.ipAddress, null);
    assert.deepEqual(event.payload, {});
    assert.equal(event.after, null);
    assert.equal((await stored(repos)).length, 1);
});

void test("R5: los sinks transaccionales corren en orden, despues del append y con la secuencia", async () => {
    const calls: string[] = [];
    const { repos, recorder } = setup({
        sinks: [
            {
                onRecorded: async (item) => {
                    calls.push(`uno:${String(item.sequence)}:${String((await stored(repos)).length)}`);
                },
            },
            { onRecorded: () => Promise.resolve(void calls.push("dos")) },
        ],
    });
    await repos.unitOfWork.run(() => recorder.record(draft()));
    assert.deepEqual(calls, ["uno:1:1", "dos"]);
});

void test("R5/R14: si un sink lanza la operacion se revierte completa y nada se entrega", async () => {
    const { repos, recorder, delivered } = setup({
        sinks: [{ onRecorded: () => Promise.reject(new Error("sink roto")) }],
    });
    await assert.rejects(() => repos.unitOfWork.run(() => recorder.record(draft())), /sink roto/);
    assert.deepEqual(await stored(repos), []);
    assert.deepEqual(delivered, []);
});

void test("R6: la entrega al bus ocurre solo tras el commit exterior", async () => {
    const { repos, recorder, delivered } = setup();
    await repos.unitOfWork.run(async () => {
        await recorder.record(draft());
        await recorder.record(draft());
        assert.equal(delivered.length, 0);
    });
    assert.equal(delivered.length, 2);
    assert.deepEqual(
        delivered.map((item) => item.sequence),
        [1, 2],
    );
});

void test("R6: si la transaccion revierte despues del record no hay evento ni entrega", async () => {
    const { repos, recorder, delivered } = setup();
    await assert.rejects(() =>
        repos.unitOfWork.run(async () => {
            await recorder.record(draft());
            throw new Error("falla posterior");
        }),
    );
    assert.deepEqual(await stored(repos), []);
    assert.deepEqual(delivered, []);
});

void test("R6: un doble de UoW sin afterCommit entrega de inmediato", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const bus = new DomainEventBus();
    const seen: number[] = [];
    bus.subscribe({ handle: (item) => void seen.push(item.sequence) });
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: { run: (operation) => operation() },
        bus,
    });
    await recorder.record(draft());
    assert.deepEqual(seen, [1]);
});

void test("R1/R5: un borrador invalido lanza DomainValidationError y no persiste", async () => {
    const { repos, recorder } = setup();
    await assert.rejects(() => recorder.record(draft({ context: { ownerUserId: "no-uuid" } })), DomainValidationError);
    await assert.rejects(() => recorder.record(draft({ aggregateId: "" })), DomainValidationError);
    assert.deepEqual(await stored(repos), []);
});

void test("R5: el recorder nulo devuelve el evento sin persistir ni entregar", async () => {
    const event = await noopDomainEventRecorder.record(draft());
    assert.equal(event.type, DomainEventType.EXPENSE_CREATED);
});
