import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AuditLogSink } from "../src/application/audit-log-sink.js";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import type { DomainEventDraft, TransactionalEventSink } from "../src/application/domain-event-recorder.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { PersistenceError } from "../src/domain/errors.js";
import type { IAuditLogRepository } from "../src/domain/repositories/audit-log-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { allEntries, allEvents, assertReconciled } from "./support/audit-log.js";

const draft = (overrides: Partial<DomainEventDraft> = {}): DomainEventDraft => ({
    type: DomainEventType.EXPENSE_CREATED,
    aggregateId: randomUUID(),
    groupId: randomUUID(),
    context: { ownerUserId: randomUUID(), ipAddress: "10.0.0.7" },
    payload: { amountInCents: 5, noVaAlaBitacora: true },
    before: null,
    after: { id: "x", amountInCents: 5 },
    ...overrides,
});

function setup(options: { audit?: IAuditLogRepository; sinks?: TransactionalEventSink[] } = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const audit = options.audit ?? repos.auditLogRepository;
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(audit), ...(options.sinks ?? [])],
    });
    return { repos, recorder };
}

void test("R4: cada evento registrado produce exactamente una entrada con su eventId y sus campos", async () => {
    const { repos, recorder } = setup();
    for (let index = 0; index < 4; index += 1) {
        await repos.unitOfWork.run(() => recorder.record(draft()));
    }
    assert.equal(await assertReconciled(repos), 4);
    const entries = await allEntries(repos.auditLogRepository);
    assert.equal(new Set(entries.map((stored) => stored.entry.eventId)).size, 4);
    assert.equal(new Set(entries.map((stored) => stored.entry.id)).size, 4);
    assert.equal(entries[0].entry.ipAddress, "10.0.0.7");
});

void test("R4: la entrada nunca lleva el payload del evento", async () => {
    const { repos, recorder } = setup();
    await repos.unitOfWork.run(() => recorder.record(draft()));
    const [stored] = await allEntries(repos.auditLogRepository);
    assert.doesNotMatch(JSON.stringify(stored), /noVaAlaBitacora|payload/);
});

void test("R4: el sink no distingue tipos: los 53 del catalogo producen entrada sin tocar el sink", async () => {
    const { repos, recorder } = setup();
    for (const type of Object.values(DomainEventType)) {
        await repos.unitOfWork.run(() => recorder.record(draft({ type })));
    }
    assert.equal(await assertReconciled(repos), 53);
    const actions = (await allEntries(repos.auditLogRepository)).map((stored) => stored.entry.action);
    assert.deepEqual(actions.sort(), Object.values(DomainEventType).sort());
});

void test("R4: el sink de auditoria corre antes que los demas, en la misma transaccion", async () => {
    const seen: string[] = [];
    const repos = createMemoryRepositories({ seedCatalog: false });
    const later: TransactionalEventSink = {
        async onRecorded() {
            seen.push(`despues:${String((await allEntries(repos.auditLogRepository)).length)}`);
        },
    };
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(repos.auditLogRepository), later],
    });
    await repos.unitOfWork.run(() => recorder.record(draft()));
    assert.deepEqual(seen, ["despues:1"]);
});

void test("R5: un sink posterior que falla revierte tambien la entrada y el evento", async () => {
    const failing: TransactionalEventSink = { onRecorded: () => Promise.reject(new Error("sink roto")) };
    const { repos, recorder } = setup({ sinks: [failing] });
    await assert.rejects(
        repos.unitOfWork.run(() => recorder.record(draft())),
        /sink roto/,
    );
    assert.deepEqual(await allEvents(repos.eventRepository), []);
    assert.deepEqual(await allEntries(repos.auditLogRepository), []);
});

void test("R5: un repositorio de auditoria que lanza aborta la operacion y no deja evento", async () => {
    const broken: IAuditLogRepository = {
        append: () => Promise.reject(new PersistenceError("audit down")),
        eraseActor: () => Promise.resolve(),
        search: () => Promise.resolve({ items: [], total: 0 }),
    };
    const { repos, recorder } = setup({ audit: broken });
    await assert.rejects(
        repos.unitOfWork.run(() => recorder.record(draft())),
        PersistenceError,
    );
    assert.deepEqual(await allEvents(repos.eventRepository), []);
});

void test("R5: una entrada invalida (clave sensible en el estado) revierte el evento con DomainValidationError", async () => {
    const { repos, recorder } = setup();
    await assert.rejects(
        repos.unitOfWork.run(() => recorder.record(draft({ after: { id: "x", passwordHash: "h" } }))),
        { name: "DomainValidationError" },
    );
    assert.deepEqual(await allEvents(repos.eventRepository), []);
    assert.deepEqual(await allEntries(repos.auditLogRepository), []);
});

void test("R14: los console.error y console.warn capturados durante una operacion no contienen estados ni IP", async () => {
    const lines: string[] = [];
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
        const { repos, recorder } = setup();
        await repos.unitOfWork.run(() => recorder.record(draft({ after: { id: "estado-privado" } })));
        const failing: TransactionalEventSink = { onRecorded: () => Promise.reject(new Error("falla")) };
        const second = setup({ sinks: [failing] });
        await assert.rejects(second.repos.unitOfWork.run(() => second.recorder.record(draft())));
    } finally {
        console.error = originalError;
        console.warn = originalWarn;
    }
    assert.doesNotMatch(lines.join("\n"), /estado-privado|10\.0\.0\.7/);
});
