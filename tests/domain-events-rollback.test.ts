import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import type { TransactionalEventSink } from "../src/application/domain-event-recorder.js";
import type { SettlementChangedEvent } from "../src/application/settlement-events.js";
import type { UnitOfWork } from "../src/application/unit-of-work.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { AccountType } from "../src/domain/enums.js";
import type { IEventRepository } from "../src/domain/repositories/event-repository.js";
import type { InMemoryEventRepository } from "../src/infrastructure/memory/in-memory-event-repository.js";
import { withEntities } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";
import { createMemoryRepositories, seedAccount, startTestAppWith } from "./helpers.js";
import { settlementWorld } from "./support/settlement-http.js";

function quiet<T>(run: () => Promise<T>): Promise<T> {
    const original = console.error;
    console.error = () => undefined;
    return run().finally(() => {
        console.error = original;
    });
}

const failingSink: TransactionalEventSink = { onRecorded: () => Promise.reject(new Error("sink roto")) };

function failingAppend(inner: InMemoryEventRepository): IEventRepository & { snapshot(): void; rollback(): void } {
    return {
        append: () => Promise.reject(new Error("append roto")),
        search: (query) => inner.search(query),
        eraseActor: (userId) => inner.eraseActor(userId),
        readAfter: (sequence, limit) => inner.readAfter(sequence, limit),
        snapshot: () => {
            inner.snapshot();
        },
        rollback: () => {
            inner.rollback();
        },
    };
}

// Simula un fallo posterior al record (p. ej. al confirmar): la operacion ya registro su evento dentro de la tx.
function failingAfterOperation(inner: UnitOfWork): UnitOfWork {
    return {
        run: (operation) =>
            inner.run(async () => {
                await operation();
                throw new Error("fallo tras el record");
            }),
        afterCommit: (hook) => inner.afterCommit?.(hook),
    };
}

function deliveries() {
    const bus = new DomainEventBus();
    const delivered: StoredDomainEvent[] = [];
    bus.subscribe({ handle: (stored) => void delivered.push(stored) });
    return { bus, delivered };
}

const expenseCount = async (app: EntitiesApp, groupId: string): Promise<number> =>
    (await app.repos.expenseRepository.search({ page: 1, limit: 10, groupId })).total;

async function postExpense(app: EntitiesApp, h: Awaited<ReturnType<typeof settlementWorld>>) {
    return app.call("POST", "/api/v1/gastos", h.carla, {
        groupId: h.group.id,
        categoryId: await app.firstCategoryId(),
        description: "Compra",
        amountInCents: 300,
        split: [
            { userId: h.carla.user.id, amountInCents: 200 },
            { userId: h.beto.user.id, amountInCents: 100 },
        ],
    });
}

void test("R14: un sink que falla tras el append revierte el gasto completo, sin evento ni entrega", async () => {
    const seen = deliveries();
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() => postExpense(app, h));
            assert.equal(reply.status, 500);
            assert.equal(await expenseCount(app, h.group.id), 0);
            assert.deepEqual(await app.repos.eventRepository.readAfter(0, 10), []);
            assert.deepEqual(seen.delivered, []);
            assert.deepEqual(await app.repos.crossBalanceRepository.findByGroup(h.group.id), []);
        },
        { eventSinks: [failingSink], eventBus: seen.bus },
    );
});

void test("R14: si el append falla la operacion se revierte y responde el error mapeado, nunca 2xx sin evento", async () => {
    const seen = deliveries();
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() => postExpense(app, h));
            assert.equal(reply.status, 500);
            assert.equal(await expenseCount(app, h.group.id), 0);
            assert.deepEqual(await app.repos.eventRepository.readAfter(0, 10), []);
            assert.deepEqual(seen.delivered, []);
            assert.doesNotMatch(JSON.stringify(reply.body), /append roto/);
        },
        (repos) => ({
            eventRepository: failingAppend(repos.eventRepository),
            eventBus: seen.bus,
        }),
    );
});

void test("R14: un fallo posterior al record descarta el gasto, el evento y la entrega", async () => {
    const seen = deliveries();
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() => postExpense(app, h));
            assert.equal(reply.status, 500);
            assert.equal(await expenseCount(app, h.group.id), 0);
            assert.deepEqual(await app.repos.eventRepository.readAfter(0, 10), []);
            assert.deepEqual(seen.delivered, []);
        },
        (repos) => ({ unitOfWork: failingAfterOperation(repos.unitOfWork), eventBus: seen.bus }),
    );
});

void test("R14: una liquidacion cuyo sink falla no deja liquidacion, historial, evento ni publicacion de notificacion", async () => {
    const published: SettlementChangedEvent[] = [];
    const seen = deliveries();
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() =>
                app.call("POST", "/api/v1/liquidacionpagos", h.ana, {
                    groupId: h.group.id,
                    fromUserId: h.beto.user.id,
                    toUserId: h.carla.user.id,
                    amountInCents: 40,
                }),
            );
            assert.equal(reply.status, 500);
            assert.equal(
                (await app.repos.settlementRepository.search({ page: 1, limit: 10, groupId: h.group.id })).total,
                0,
            );
            assert.deepEqual(await app.repos.eventRepository.readAfter(0, 10), []);
            assert.deepEqual(published, []);
            assert.deepEqual(seen.delivered, []);
        },
        {
            eventSinks: [failingSink],
            eventBus: seen.bus,
            settlementEvents: { publish: (event) => void published.push(event) },
        },
    );
});

void test("R14: un movimiento cuyo sink falla deja saldo, movimiento y eventos intactos", async () => {
    const seen = deliveries();
    const repos = createMemoryRepositories();
    const app = await startTestAppWith(repos, { eventSinks: [failingSink], eventBus: seen.bus });
    try {
        const account = await seedAccount(repos, { name: "Debito", type: AccountType.DEBIT });
        const response = await quiet(() =>
            app.api(`/accounts/${account.id}/movements`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ type: "INCOME", amountInCents: 500, description: "x" }),
            }),
        );
        assert.equal(response.status, 500);
        assert.equal((await repos.accountRepository.findById(account.id))?.currentBalance.amountInCents, 0);
        assert.deepEqual(await repos.movementRepository.findByAccount(account.id), []);
        assert.deepEqual(await repos.eventRepository.readAfter(0, 10), []);
        assert.deepEqual(seen.delivered, []);
    } finally {
        await app.close();
    }
});

void test("R14: tras un rollback la secuencia no deja huecos en memory y el siguiente evento reutiliza el numero", async () => {
    const repos = createMemoryRepositories();
    const sinks = { fail: true };
    const app = await startTestAppWith(repos, {
        eventSinks: [
            {
                onRecorded: () => (sinks.fail ? Promise.reject(new Error("falla")) : Promise.resolve()),
            },
        ],
    });
    try {
        const send = () =>
            app.api(`/accounts`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ name: "Cuenta", type: "DEBIT" }),
            });
        assert.equal((await quiet(send)).status, 500);
        sinks.fail = false;
        assert.equal((await send()).status, 201);
        const events = await repos.eventRepository.readAfter(0, 10);
        assert.deepEqual(
            events.map((stored) => stored.sequence),
            [1],
        );
    } finally {
        await app.close();
    }
});

void test("R6: tras confirmar se entrega al bus y un manejador que lanza no cambia la respuesta", async () => {
    const bus = new DomainEventBus();
    const delivered: string[] = [];
    bus.subscribe({
        handle: () => {
            throw new Error("manejador roto");
        },
    });
    bus.subscribe({ handle: (stored) => void delivered.push(stored.event.type) });
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() => postExpense(app, h));
            assert.equal(reply.status, 201);
            assert.deepEqual(delivered, ["expense.created"]);
            assert.equal((await app.repos.eventRepository.readAfter(0, 10)).length, 1);
        },
        { eventBus: bus },
    );
});
