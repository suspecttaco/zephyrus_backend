import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import type { DomainEvent } from "../../src/domain/entities/domain-event.js";
import type { EventSearchQuery, EventVisibility } from "../../src/domain/repositories/event-repository.js";
import { makeEvent } from "../support/domain-events.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const ALL: EventVisibility = { kind: "all" };
const PAGE = { page: 1, limit: 50 } as const;

const at = (minute: number): Date => new Date(Date.UTC(2026, 10, 20, 10, minute));

export function defineEventRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`event repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const search = (repos: ContractRepositories, query: Partial<EventSearchQuery> = {}) =>
            repos.eventRepository.search({ ...PAGE, visibility: ALL, ...query });
        const ids = (items: { event: DomainEvent }[]): string[] => items.map(({ event }) => event.id);

        void test("R16: append asigna secuencias estrictamente crecientes y devuelve el mismo evento", () =>
            withRepos(async (repos) => {
                const first = makeEvent();
                const second = makeEvent();
                const storedFirst = await repos.eventRepository.append(first);
                const storedSecond = await repos.eventRepository.append(second);
                assert.equal(storedFirst.event, first);
                assert.ok(Number.isSafeInteger(storedFirst.sequence));
                assert.ok(storedSecond.sequence > storedFirst.sequence);
            }));

        void test("R4: append y lectura conservan todos los campos del evento", () =>
            withRepos(async (repos) => {
                const event = makeEvent({
                    type: DomainEventType.SETTLEMENT_STATUS_CHANGED,
                    payload: { fromStatus: "A", toStatus: "B", lista: [1, "dos", null, { tres: 3 }], flag: true },
                    before: { id: "x", monto: 10 },
                    after: { id: "x", monto: 20 },
                    ipAddress: "::1",
                });
                const stored = await repos.eventRepository.append(event);
                const page = await search(repos);
                assert.equal(page.total, 1);
                assert.equal(page.items[0].sequence, stored.sequence);
                assert.deepEqual(page.items[0].event.toProps(), event.toProps());
            }));

        void test("R4: un evento sin hogar, IP ni estados conserva los null", () =>
            withRepos(async (repos) => {
                const event = makeEvent({ groupId: null, ipAddress: null, before: null, after: null, payload: {} });
                await repos.eventRepository.append(event);
                const [stored] = (await search(repos)).items;
                assert.equal(stored.event.groupId, null);
                assert.equal(stored.event.ipAddress, null);
                assert.equal(stored.event.before, null);
                assert.equal(stored.event.after, null);
                assert.deepEqual(stored.event.payload, {});
            }));

        void test("R16: readAfter devuelve los mayores en orden ascendente y acotados por limit", () =>
            withRepos(async (repos) => {
                const events = [makeEvent(), makeEvent(), makeEvent(), makeEvent()];
                const stored = [];
                for (const event of events) stored.push(await repos.eventRepository.append(event));
                const all = await repos.eventRepository.readAfter(0, 100);
                assert.deepEqual(ids(all), ids(stored));
                assert.deepEqual(
                    all.map((item) => item.sequence),
                    stored.map((item) => item.sequence),
                );
                const limited = await repos.eventRepository.readAfter(0, 2);
                assert.deepEqual(ids(limited), [events[0].id, events[1].id]);
                const rest = await repos.eventRepository.readAfter(stored[1].sequence, 100);
                assert.deepEqual(ids(rest), [events[2].id, events[3].id]);
                assert.deepEqual(await repos.eventRepository.readAfter(stored[3].sequence, 100), []);
            }));

        void test("R19: la busqueda por defecto es de la secuencia mas nueva a la mas vieja y pagina con total", () =>
            withRepos(async (repos) => {
                const events = Array.from({ length: 5 }, () => makeEvent());
                for (const event of events) await repos.eventRepository.append(event);
                const first = await search(repos, { page: 1, limit: 2 });
                const second = await search(repos, { page: 2, limit: 2 });
                const third = await search(repos, { page: 3, limit: 2 });
                assert.equal(first.total, 5);
                assert.deepEqual(ids(first.items), [events[4].id, events[3].id]);
                assert.deepEqual(ids(second.items), [events[2].id, events[1].id]);
                assert.deepEqual(ids(third.items), [events[0].id]);
                assert.equal((await search(repos, { page: 9, limit: 2 })).items.length, 0);
                const ascending = await search(repos, { sortBy: "sequence", order: "asc" });
                assert.deepEqual(ids(ascending.items), ids(events.map((event) => ({ event }))));
            }));

        void test("R19: sortBy occurredAt ordena por instante y desempata por secuencia en la misma direccion", () =>
            withRepos(async (repos) => {
                const late = makeEvent({ occurredAt: at(30) });
                const earlyA = makeEvent({ occurredAt: at(10) });
                const earlyB = makeEvent({ occurredAt: at(10) });
                for (const event of [late, earlyA, earlyB]) await repos.eventRepository.append(event);
                assert.deepEqual(ids((await search(repos, { sortBy: "occurredAt", order: "asc" })).items), [
                    earlyA.id,
                    earlyB.id,
                    late.id,
                ]);
                assert.deepEqual(ids((await search(repos, { sortBy: "occurredAt", order: "desc" })).items), [
                    late.id,
                    earlyB.id,
                    earlyA.id,
                ]);
            }));

        void test("R20: filtra por tipo, agregado, agregadoId y grupo, solos y combinados", () =>
            withRepos(async (repos) => {
                const group = randomUUID();
                const expense = makeEvent({ type: DomainEventType.EXPENSE_CREATED, groupId: group });
                const expenseDeleted = makeEvent({
                    type: DomainEventType.EXPENSE_DELETED,
                    groupId: group,
                    aggregateId: expense.aggregateId,
                });
                const settlement = makeEvent({ type: DomainEventType.SETTLEMENT_CREATED, groupId: group });
                const elsewhere = makeEvent({ type: DomainEventType.EXPENSE_CREATED, groupId: randomUUID() });
                for (const event of [expense, expenseDeleted, settlement, elsewhere]) {
                    await repos.eventRepository.append(event);
                }
                const idsOf = async (query: Partial<EventSearchQuery>) =>
                    ids((await search(repos, query)).items).sort();
                assert.deepEqual(
                    await idsOf({ type: DomainEventType.EXPENSE_CREATED }),
                    [expense.id, elsewhere.id].sort(),
                );
                assert.deepEqual(await idsOf({ aggregate: "settlement" }), [settlement.id]);
                assert.deepEqual(
                    await idsOf({ aggregateId: expense.aggregateId }),
                    [expense.id, expenseDeleted.id].sort(),
                );
                assert.deepEqual(
                    await idsOf({ groupId: group }),
                    [expense.id, expenseDeleted.id, settlement.id].sort(),
                );
                assert.deepEqual(
                    await idsOf({ groupId: group, aggregate: "expense", type: DomainEventType.EXPENSE_DELETED }),
                    [expenseDeleted.id],
                );
                assert.deepEqual(await idsOf({ groupId: group, type: DomainEventType.ACCOUNT_CREATED }), []);
                assert.equal((await search(repos, { groupId: group })).total, 3);
            }));

        void test("R20: un aggregateId o grupo mal formado no devuelve nada ni falla", () =>
            withRepos(async (repos) => {
                await repos.eventRepository.append(makeEvent());
                assert.equal((await search(repos, { aggregateId: "no-es-uuid" })).total, 0);
                assert.equal((await search(repos, { groupId: "no-es-uuid" })).total, 0);
                assert.equal(
                    (await search(repos, { visibility: { kind: "scoped", userId: "x", groupIds: [] } })).total,
                    0,
                );
            }));

        void test("R20: from es inclusivo y to exclusivo", () =>
            withRepos(async (repos) => {
                const events = [at(0), at(10), at(20), at(30)].map((occurredAt) => makeEvent({ occurredAt }));
                for (const event of events) await repos.eventRepository.append(event);
                const window = async (query: Partial<EventSearchQuery>) =>
                    ids((await search(repos, { ...query, order: "asc" })).items);
                assert.deepEqual(await window({ from: at(10), to: at(30) }), [events[1].id, events[2].id]);
                assert.deepEqual(await window({ from: at(10) }), [events[1].id, events[2].id, events[3].id]);
                assert.deepEqual(await window({ to: at(10) }), [events[0].id]);
                assert.deepEqual(await window({ from: at(10), to: at(10) }), []);
            }));

        void test("R22: la visibilidad acotada ve sus hogares y sus eventos personales, y total cuenta lo visible", () =>
            withRepos(async (repos) => {
                const me = randomUUID();
                const other = randomUUID();
                const mine = randomUUID();
                const theirs = randomUUID();
                const inMine = makeEvent({ groupId: mine, actorId: other });
                const inTheirs = makeEvent({ groupId: theirs, actorId: me });
                const personalMine = makeEvent({ groupId: null, actorId: me });
                const personalOther = makeEvent({ groupId: null, actorId: other });
                for (const event of [inMine, inTheirs, personalMine, personalOther]) {
                    await repos.eventRepository.append(event);
                }
                const scoped: EventVisibility = { kind: "scoped", userId: me, groupIds: [mine] };
                const page = await search(repos, { visibility: scoped });
                assert.equal(page.total, 2);
                assert.deepEqual(ids(page.items).sort(), [inMine.id, personalMine.id].sort());
                assert.equal((await search(repos, { visibility: ALL })).total, 4);

                const none = await search(repos, { visibility: { kind: "scoped", userId: me, groupIds: [] } });
                assert.deepEqual(ids(none.items), [personalMine.id]);

                const probing = await search(repos, { visibility: scoped, aggregateId: inTheirs.aggregateId });
                assert.deepEqual([probing.items.length, probing.total], [0, 0]);
                const foreignGroup = await search(repos, { visibility: scoped, groupId: theirs });
                assert.deepEqual([foreignGroup.items.length, foreignGroup.total], [0, 0]);

                const paged = await search(repos, { visibility: scoped, page: 2, limit: 1 });
                assert.equal(paged.total, 2);
                assert.equal(paged.items.length, 1);
            }));

        void test("R20: un agregado personal con hogar solo lo ve su autor aunque el hogar sea visible", () =>
            withRepos(async (repos) => {
                const me = randomUUID();
                const other = randomUUID();
                const home = randomUUID();
                const debtByOther = makeEvent({
                    type: DomainEventType.HOUSEHOLD_DEBT_CREATED,
                    groupId: home,
                    actorId: other,
                });
                const debtByMe = makeEvent({
                    type: DomainEventType.HOUSEHOLD_DEBT_CREATED,
                    groupId: home,
                    actorId: me,
                });
                const expense = makeEvent({ groupId: home, actorId: other });
                for (const event of [debtByOther, debtByMe, expense]) await repos.eventRepository.append(event);
                const scoped: EventVisibility = { kind: "scoped", userId: me, groupIds: [home] };
                const page = await search(repos, { visibility: scoped });
                assert.deepEqual(ids(page.items).sort(), [debtByMe.id, expense.id].sort());
                assert.equal(page.total, 2);
                const probing = await search(repos, { visibility: scoped, aggregateId: debtByOther.aggregateId });
                assert.deepEqual([probing.items.length, probing.total], [0, 0]);
                assert.equal((await search(repos, { visibility: ALL })).total, 3);
            }));
    });
}
