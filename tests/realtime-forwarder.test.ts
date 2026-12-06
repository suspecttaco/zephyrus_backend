import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BudgetExceededDetector } from "../src/application/realtime/budget-exceeded-detector.js";
import { RealtimeEventForwarder } from "../src/application/realtime/realtime-event-forwarder.js";
import { RealtimeHub } from "../src/application/realtime/realtime-hub.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import type { DomainEventProps } from "../src/domain/entities/domain-event.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { makeEvent } from "./support/domain-events.js";
import { FakeConnection, FakeMemberships } from "./support/realtime-support.js";

const GROUP = randomUUID();
const OWNER = randomUUID();
const OTHER = randomUUID();

async function setup(detector?: BudgetExceededDetector) {
    const memberships = new FakeMemberships();
    memberships.add(GROUP, "ana");
    const hub = new RealtimeHub(memberships);
    const accounts = new InMemoryAccountRepository();
    const account = Account.create({
        id: randomUUID(),
        userId: OWNER,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100000,
        cutOffDay: 5,
        paymentDueDays: 20,
    });
    await accounts.save(account);
    const ana = new FakeConnection("ana");
    const owner = new FakeConnection(OWNER);
    const other = new FakeConnection(OTHER);
    for (const connection of [ana, owner, other]) hub.add(connection);
    return { forwarder: new RealtimeEventForwarder(hub, accounts, detector), hub, account, ana, owner, other };
}

function stored(overrides: Partial<DomainEventProps>) {
    return { sequence: 1, event: makeEvent({ groupId: GROUP, ...overrides }) };
}

const expenseAfter = {
    id: "e",
    categoryId: "cat-1",
    amountInCents: 1500,
    secret: "no",
    date: "2026-12-01T00:00:00.000Z",
};

void test("expense.created emite el gasto y el cambio de balance con la lista blanca exacta", async () => {
    const { forwarder, ana } = await setup();
    const event = stored({
        type: DomainEventType.EXPENSE_CREATED,
        ipAddress: "10.0.0.9",
        payload: { amountInCents: 1500, paidBy: "ana", participantCount: 2, ip: "10.0.0.9" },
        after: expenseAfter,
    });

    await forwarder.handle(event);

    const [created, balance] = ana.messages();
    assert.deepEqual(Object.keys(created).sort(), ["data", "groupId", "id", "occurredAt", "type"]);
    assert.equal(created.type, "expense.created");
    assert.equal(created.id, event.event.id);
    assert.equal(created.occurredAt, "2026-11-20T10:00:00.000Z");
    assert.equal(created.groupId, GROUP);
    assert.deepEqual(created.data, {
        expenseId: event.event.aggregateId,
        categoryId: "cat-1",
        amountInCents: 1500,
        paidBy: "ana",
        participantCount: 2,
    });
    assert.equal(balance.type, "balance.changed");
    assert.equal(balance.id, event.event.id);
    assert.deepEqual(balance.data, { cause: "expense.created" });
    assert.equal(ana.messages().length, 2);
    assert.ok(!ana.sent.join("").includes("10.0.0.9"));
    assert.ok(!ana.sent.join("").includes("secret"));
});

void test("investment.* y shopping_list.* no generan mensaje de tiempo real ni balance.changed", async () => {
    for (const type of [
        DomainEventType.SHOPPING_LIST_CREATED,
        DomainEventType.SHOPPING_LIST_ITEM_ADDED,
        DomainEventType.SHOPPING_LIST_ITEM_PURCHASED,
        DomainEventType.INVESTMENT_CREATED,
        DomainEventType.INVESTMENT_CONTRIBUTION_REGISTERED,
        DomainEventType.INVESTMENT_RETURN_REGISTERED,
    ]) {
        const { forwarder, ana } = await setup();
        await forwarder.handle(stored({ type, payload: { amountInCents: 900 }, after: { investedInCents: 900 } }));
        assert.equal(ana.messages().length, 0, type);
    }
});

void test("cada causa de balance emite un unico balance.changed sin importes", async () => {
    for (const type of [
        DomainEventType.EXPENSE_UPDATED,
        DomainEventType.EXPENSE_DELETED,
        DomainEventType.PARTICIPATION_CREATED,
        DomainEventType.PARTICIPATION_UPDATED,
        DomainEventType.PARTICIPATION_DELETED,
        DomainEventType.SETTLEMENT_SETTLED,
        DomainEventType.LOAN_REGISTERED,
        DomainEventType.LOAN_PAYMENT_REGISTERED,
        DomainEventType.LOAN_LIQUIDATED,
    ]) {
        const { forwarder, ana } = await setup();
        const event = stored({
            type,
            payload: { amountInCents: 900 },
            before: { amountInCents: 1 },
            after: { amountInCents: 2 },
        });

        await forwarder.handle(event);

        assert.equal(ana.messages().length, 1, type);
        const [message] = ana.messages();
        assert.equal(message.type, "balance.changed");
        assert.equal(message.id, event.event.id);
        assert.deepEqual(message.data, { cause: type });
    }
});

void test("una liquidacion que pasa a verificada mueve el balance y otras transiciones no", async () => {
    const { forwarder, ana } = await setup();
    await forwarder.handle(
        stored({ type: DomainEventType.SETTLEMENT_STATUS_CHANGED, after: { status: "VERIFIED_SETTLED" } }),
    );
    assert.deepEqual(
        ana.messages().map((m) => m.data),
        [{ cause: "settlement.status_changed" }],
    );

    await forwarder.handle(stored({ type: DomainEventType.SETTLEMENT_STATUS_CHANGED, after: { status: "PAID" } }));
    assert.equal(ana.messages().length, 1);
});

void test("los eventos que no son de tiempo real no emiten nada", async () => {
    const { forwarder, ana, owner } = await setup();
    for (const type of [
        DomainEventType.ACCOUNT_CREATED,
        DomainEventType.ACCOUNT_UPDATED,
        DomainEventType.ACCOUNT_DELETED,
        DomainEventType.MOVEMENT_CREATED,
        DomainEventType.MOVEMENT_UPDATED,
        DomainEventType.MOVEMENT_DELETED,
        DomainEventType.USER_ROLE_CHANGED,
        DomainEventType.SETTLEMENT_CREATED,
        DomainEventType.SETTLEMENT_UPDATED,
        DomainEventType.SETTLEMENT_DELETED,
    ]) {
        await forwarder.handle(stored({ type, groupId: type.startsWith("settlement") ? GROUP : null }));
    }
    assert.equal(ana.sent.length, 0);
    assert.equal(owner.sent.length, 0);
});

void test("cada evento de parcialidades llega solo al dueno de la cuenta con la lista blanca exacta", async () => {
    const cases = [
        [DomainEventType.INSTALLMENT_PURCHASE_CREATED, "installment.created"],
        [DomainEventType.INSTALLMENT_PURCHASE_PAID, "installment.paid"],
        [DomainEventType.INSTALLMENT_PURCHASE_ADVANCED, "installment.advanced"],
        [DomainEventType.INSTALLMENT_PURCHASE_CANCELLED, "installment.cancelled"],
    ] as const;
    for (const [type, expected] of cases) {
        const { forwarder, account, owner, ana, other } = await setup();
        const event = stored({
            type,
            groupId: null,
            payload: { accountId: account.id, count: 2 },
            before: { paidInstallments: 0 },
            after: { id: "p", paidInstallments: 3, totalInstallments: 12, monthlyPaymentInCents: 9999 },
        });

        await forwarder.handle(event);

        assert.equal(owner.messages().length, 1, type);
        const [message] = owner.messages();
        assert.equal(message.type, expected);
        assert.equal(message.groupId, null);
        assert.equal(message.id, event.event.id);
        assert.deepEqual(message.data, {
            purchaseId: event.event.aggregateId,
            accountId: account.id,
            paidInstallments: 3,
            totalInstallments: 12,
        });
        assert.equal(ana.sent.length + other.sent.length, 0);
    }
});

void test("una compra a parcialidades de una cuenta inexistente no emite ni lanza", async () => {
    const { forwarder, owner } = await setup();
    await assert.doesNotReject(
        forwarder.handle(
            stored({
                type: DomainEventType.INSTALLMENT_PURCHASE_PAID,
                groupId: null,
                payload: { accountId: randomUUID() },
            }),
        ),
    );
    await assert.doesNotReject(
        forwarder.handle(stored({ type: DomainEventType.INSTALLMENT_PURCHASE_PAID, groupId: null, payload: {} })),
    );
    assert.equal(owner.sent.length, 0);
});

void test("el detector solo se consulta si hay clientes del grupo conectados", async () => {
    let reads = 0;
    const detector = new BudgetExceededDetector(
        {
            findOverlapping: () => {
                reads += 1;
                return Promise.resolve([]);
            },
        },
        { listByGroup: () => Promise.resolve([]) },
    );
    const memberships = new FakeMemberships();
    memberships.add(GROUP, "ana");
    const hub = new RealtimeHub(memberships);
    const forwarder = new RealtimeEventForwarder(hub, new InMemoryAccountRepository(), detector);
    const event = stored({ type: DomainEventType.EXPENSE_CREATED, payload: {}, after: expenseAfter });

    await forwarder.handle(event);
    assert.equal(reads, 0);

    hub.add(new FakeConnection("ana"));
    await forwarder.handle(event);
    assert.equal(reads, 1);
});

void test("un fallo del detector no impide los demas mensajes ni lanza", async () => {
    const detector = new BudgetExceededDetector(
        { findOverlapping: () => Promise.reject(new Error("db down")) },
        { listByGroup: () => Promise.resolve([]) },
    );
    const { forwarder, ana } = await setup(detector);

    await assert.doesNotReject(
        forwarder.handle(stored({ type: DomainEventType.EXPENSE_CREATED, payload: {}, after: expenseAfter })),
    );

    assert.deepEqual(
        ana.messages().map((m) => m.type),
        ["expense.created", "balance.changed"],
    );
});
