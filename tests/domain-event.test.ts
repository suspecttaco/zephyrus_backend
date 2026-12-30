import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainAggregate, DomainEventType, aggregateOf, isDomainEventType } from "../src/domain/domain-event-types.js";
import { DomainEvent, MAX_EVENT_STATE_BYTES } from "../src/domain/entities/domain-event.js";
import type { DomainEventProps, JsonObject } from "../src/domain/entities/domain-event.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { eventProps, makeEvent } from "./support/domain-events.js";

const EXPECTED_TYPES = [
    "expense.created",
    "expense.updated",
    "expense.deleted",
    "participation.created",
    "participation.updated",
    "participation.deleted",
    "settlement.created",
    "settlement.updated",
    "settlement.deleted",
    "settlement.status_changed",
    "settlement.settled",
    "account.created",
    "account.updated",
    "account.deleted",
    "movement.created",
    "movement.updated",
    "movement.deleted",
    "installment_purchase.created",
    "installment_purchase.paid",
    "installment_purchase.advanced",
    "installment_purchase.cancelled",
    "user.role_changed",
    "loan.registered",
    "loan.payment_registered",
    "loan.liquidated",
    "investment.created",
    "investment.contribution_registered",
    "investment.return_registered",
    "shopping_list.created",
    "shopping_list.item_added",
    "shopping_list.item_purchased",
    "installment_purchase.charged",
    "contact.created",
    "contact.updated",
    "contact.archived",
    "contact.restored",
    "contact.deleted",
    "personal_debt.created",
    "personal_debt.collected",
    "personal_debt.settled",
    "personal_debt.cancelled",
    "personal_debt.installments_synced",
    "personal_debt.due_date_changed",
    "household_debt.created",
    "household_debt.collected",
    "household_debt.settled",
    "household_debt.cancelled",
    "household_debt.disputed",
    "household_debt.dispute_withdrawn",
    "household_debt.dispute_resolved",
    "household_debt.due_date_changed",
    "recurring_payment.created",
    "recurring_payment.updated",
    "recurring_payment.deleted",
    "user_preferences.updated",
    "installment_purchase.rescheduled",
    "user.support_password_link_requested",
    "user.support_password_link_failed",
    "user.support_email_change_requested",
    "user.support_email_change_confirmed",
    "user.support_email_change_cancelled",
    "user.support_email_change_applied",
    "user.support_email_change_failed",
    "installment_purchase.updated",
];

void test("R2: el catalogo contiene exactamente los 63 tipos y quince agregados", () => {
    assert.deepEqual(Object.values(DomainEventType), EXPECTED_TYPES);
    assert.deepEqual(Object.values(DomainAggregate), [
        "expense",
        "participation",
        "settlement",
        "account",
        "movement",
        "installment_purchase",
        "user",
        "loan",
        "investment",
        "shopping_list",
        "contact",
        "personal_debt",
        "household_debt",
        "recurring_payment",
        "user_preferences",
    ]);
});

void test("R2: el agregado de cada tipo es su prefijo y un tipo desconocido se rechaza", () => {
    for (const type of Object.values(DomainEventType)) {
        assert.equal(aggregateOf(type), type.split(".")[0]);
        assert.equal(isDomainEventType(type), true);
    }
    assert.equal(isDomainEventType("expense.exploded"), false);
    assert.equal(isDomainEventType(7), false);
    assert.throws(() => makeEvent({ type: "expense.exploded" as never }), DomainValidationError);
});

void test("R1: se construye un evento inmutable con todos sus campos", () => {
    const props = eventProps({ before: { a: 1 }, after: { a: 2 }, ipAddress: null, groupId: null });
    const event = DomainEvent.create(props);
    assert.deepEqual(event.toProps(), props);
    assert.equal(event.ipAddress, null);
    assert.equal(event.groupId, null);
    assert.equal(Object.isFrozen(event.payload), true);
    assert.throws(() => {
        event.payload.extra = 1;
    }, TypeError);
});

void test("R1: normaliza a minusculas los identificadores y copia el estado", () => {
    const source: JsonObject = { nested: { list: [1, 2] } };
    const upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    const event = makeEvent({ aggregateId: upper, payload: source });
    assert.equal(event.aggregateId, upper.toLowerCase());
    (source.nested as JsonObject).list = [9];
    assert.deepEqual(event.payload, { nested: { list: [1, 2] } });
});

void test("R1: rechaza aggregate que no corresponde al tipo, ids vacios o no UUID y fechas invalidas", () => {
    const invalid: Partial<DomainEventProps>[] = [
        { aggregate: DomainAggregate.SETTLEMENT },
        { id: "" },
        { id: "no-uuid" },
        { aggregateId: "" },
        { aggregateId: "123" },
        { actorId: "" },
        { actorId: "usuario-1" },
        { groupId: "" },
        { groupId: "hogar" },
        { occurredAt: new Date("no es fecha") },
        { ipAddress: "" },
        { ipAddress: "1".repeat(46) },
    ];
    for (const overrides of invalid) {
        assert.throws(() => makeEvent(overrides), DomainValidationError, JSON.stringify(overrides));
    }
});

void test("R1: rechaza estados que no son JSON plano", () => {
    const invalid: unknown[] = [
        { fecha: new Date() },
        { f: () => 1 },
        { n: Number.NaN },
        { n: Number.POSITIVE_INFINITY },
        { s: Symbol("x") },
        { m: new Map() },
        { i: 10n },
        [1, 2],
        "texto",
        null,
    ];
    for (const payload of invalid) {
        assert.throws(() => makeEvent({ payload: payload as JsonObject }), DomainValidationError, String(payload));
    }
    assert.throws(() => makeEvent({ before: [] as unknown as JsonObject }), DomainValidationError);
    assert.throws(() => makeEvent({ after: "x" as unknown as JsonObject }), DomainValidationError);
    class Custom {
        value = 1;
    }
    assert.throws(
        () => makeEvent({ payload: { custom: new Custom() } as unknown as JsonObject }),
        DomainValidationError,
    );
});

void test("R3: un estado de mas de 16 KiB se rechaza y uno justo en el limite se acepta", () => {
    const overhead = JSON.stringify({ t: "" }).length;
    const exact = { t: "a".repeat(MAX_EVENT_STATE_BYTES - overhead) };
    assert.equal(Buffer.byteLength(JSON.stringify(exact)), MAX_EVENT_STATE_BYTES);
    assert.doesNotThrow(() => makeEvent({ payload: exact }));
    const over = { t: "a".repeat(MAX_EVENT_STATE_BYTES - overhead + 1) };
    assert.throws(() => makeEvent({ payload: over }), DomainValidationError);
    assert.throws(() => makeEvent({ before: over }), DomainValidationError);
    assert.throws(() => makeEvent({ after: over }), DomainValidationError);
});

void test("R3: el limite se mide en bytes UTF-8, no en caracteres", () => {
    const overhead = JSON.stringify({ t: "" }).length;
    const chars = Math.floor((MAX_EVENT_STATE_BYTES - overhead) / 3) + 1;
    assert.throws(() => makeEvent({ payload: { t: "€".repeat(chars) } }), DomainValidationError);
});

void test("R1: restore valida igual que create", () => {
    assert.throws(() => DomainEvent.restore(eventProps({ actorId: "x" })), DomainValidationError);
    assert.equal(DomainEvent.restore(eventProps()).type, DomainEventType.EXPENSE_CREATED);
});
