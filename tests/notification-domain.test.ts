import { test } from "node:test";
import assert from "node:assert/strict";
import { Notification } from "../src/domain/entities/notification.js";
import { NotificationType, SettlementStatus, type SettlementNotificationType } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { cardCutOffMessage, formatAmount, notificationMessage } from "../src/domain/notification-message.js";
import { notificationRecipients } from "../src/domain/notification-recipients.js";
import { notificationTypeFor } from "../src/domain/notification-type.js";
import { SETTLEMENT_TRANSITIONS } from "../src/domain/settlement-state-machine.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;

const EXPECTED: [SettlementStatus | null, SettlementStatus, NotificationType][] = [
    [null, CALCULATED_PENDING, NotificationType.SETTLEMENT_CREATED],
    [null, VERIFIED_SETTLED, NotificationType.SETTLEMENT_VERIFIED],
    [CALCULATED_PENDING, NOTIFIED, NotificationType.SETTLEMENT_NOTIFIED],
    [NOTIFIED, PAID_UNDER_REVIEW, NotificationType.SETTLEMENT_PAYMENT_DECLARED],
    [PAID_UNDER_REVIEW, CALCULATED_PENDING, NotificationType.SETTLEMENT_PAYMENT_REJECTED],
    [PAID_UNDER_REVIEW, VERIFIED_SETTLED, NotificationType.SETTLEMENT_VERIFIED],
    [CALCULATED_PENDING, CANCELLED, NotificationType.SETTLEMENT_CANCELLED],
    [NOTIFIED, CANCELLED, NotificationType.SETTLEMENT_CANCELLED],
    [PAID_UNDER_REVIEW, CANCELLED, NotificationType.SETTLEMENT_CANCELLED],
];

const SETTLEMENT_TYPES = Object.values(NotificationType).filter((type): type is SettlementNotificationType =>
    type.startsWith("SETTLEMENT_"),
);

function props(overrides: Partial<Parameters<typeof Notification.create>[0]> = {}) {
    return {
        id: "n1",
        userId: "u1",
        type: NotificationType.SETTLEMENT_NOTIFIED,
        settlementId: "s1",
        groupId: "g1",
        historyEntryId: "h1",
        actorUserId: "u2",
        amountInCents: 1250,
        message: "Hola",
        ...overrides,
    };
}

void test("R1: notificationTypeFor etiqueta los seis tipos con los pares que la maquina produce", () => {
    for (const [from, to, type] of EXPECTED) assert.equal(notificationTypeFor(from, to), type, `${String(from)}>${to}`);
    assert.deepEqual(new Set(EXPECTED.map(([, , type]) => type)), new Set(SETTLEMENT_TYPES));
});

void test("R1: todo par que produce la maquina o la creacion tiene tipo (una transicion nueva sin tipo falla aqui)", () => {
    const pairs: [SettlementStatus | null, SettlementStatus][] = [
        [null, CALCULATED_PENDING],
        [null, VERIFIED_SETTLED],
    ];
    for (const from of Object.values(SettlementStatus)) {
        for (const to of Object.values(SettlementStatus)) {
            if (Object.hasOwn(SETTLEMENT_TRANSITIONS[from], to)) pairs.push([from, to]);
        }
    }
    assert.equal(pairs.length, 9);
    for (const [from, to] of pairs) assert.doesNotThrow(() => notificationTypeFor(from, to), `${String(from)}>${to}`);
});

void test("R1: los pares que la maquina no produce lanzan DomainValidationError", () => {
    const invalid: [SettlementStatus | null, SettlementStatus][] = [
        [null, NOTIFIED],
        [null, CANCELLED],
        [VERIFIED_SETTLED, CANCELLED],
        [CANCELLED, CALCULATED_PENDING],
        [NOTIFIED, VERIFIED_SETTLED],
        [NOTIFIED, NOTIFIED],
    ];
    for (const [from, to] of invalid) {
        assert.throws(() => notificationTypeFor(from, to), DomainValidationError, `${String(from)}>${to}`);
    }
    assert.throws(
        () => notificationTypeFor("constructor" as unknown as SettlementStatus, NOTIFIED),
        DomainValidationError,
    );
});

void test("R4: destinatarios segun el actor", () => {
    const parties = { debtorId: "d", creditorId: "c" };
    assert.deepEqual(notificationRecipients({ ...parties, actorUserId: "d" }), ["c"]);
    assert.deepEqual(notificationRecipients({ ...parties, actorUserId: "c" }), ["d"]);
    assert.deepEqual(notificationRecipients({ ...parties, actorUserId: "admin" }), ["d", "c"]);
});

void test("R4: nunca incluye al actor, sin duplicados y siempre al menos uno", () => {
    const parties = { debtorId: "d", creditorId: "c" };
    for (const actorUserId of ["d", "c", "admin", "d"]) {
        const recipients = notificationRecipients({ ...parties, actorUserId });
        assert.ok(!recipients.includes(actorUserId));
        assert.equal(new Set(recipients).size, recipients.length);
        assert.ok(recipients.length >= 1);
    }
});

void test("R1: los mensajes usan el monto con dos decimales, caben en 500 caracteres y no llevan nombres", () => {
    assert.equal(formatAmount(1250), "$12.50");
    assert.equal(formatAmount(5), "$0.05");
    assert.equal(formatAmount(100), "$1.00");
    assert.equal(formatAmount(Number.MAX_SAFE_INTEGER), "$90071992547409.91");
    for (const type of SETTLEMENT_TYPES) {
        const message = notificationMessage(type, 1250);
        assert.ok(message.includes("$12.50"), type);
        assert.ok(message.length >= 1 && message.length <= 500, type);
        assert.equal(notificationMessage(type, 1250), message);
    }
    assert.equal(
        notificationMessage(NotificationType.SETTLEMENT_NOTIFIED, 1250),
        "Tienes una liquidación por $12.50 pendiente de pago.",
    );
    assert.equal(new Set(SETTLEMENT_TYPES.map((type) => notificationMessage(type, 100))).size, SETTLEMENT_TYPES.length);
});

void test("R1: create deja readAt en null y respeta createdAt si se indica", () => {
    const at = new Date("2030-01-01T00:00:00.000Z");
    const fresh = Notification.create(props());
    assert.equal(fresh.readAt, null);
    assert.equal(fresh.isRead(), false);
    assert.equal(Notification.create(props({ createdAt: at })).createdAt, at);
});

void test("R1: markRead conserva el primer readAt y la entidad es inmutable", () => {
    const created = new Date("2030-01-01T00:00:00.000Z");
    const first = new Date("2030-01-02T00:00:00.000Z");
    const original = Notification.create(props({ createdAt: created }));
    const read = original.markRead(first);
    assert.equal(original.readAt, null);
    assert.equal(read.readAt?.getTime(), first.getTime());
    assert.equal(read.markRead(new Date("2030-02-01T00:00:00.000Z")), read);
    assert.equal(read.toProps().readAt?.getTime(), first.getTime());
});

void test("R1: una lectura no puede preceder a la creacion", () => {
    const created = new Date("2030-01-02T00:00:00.000Z");
    const notification = Notification.create(props({ createdAt: created }));
    assert.throws(() => notification.markRead(new Date("2030-01-01T00:00:00.000Z")), DomainValidationError);
});

void test("R1: restore rechaza datos invalidos", () => {
    const valid = Notification.create(props()).toProps();
    const cases: Partial<typeof valid>[] = [
        { type: "OTHER" as unknown as NotificationType },
        { message: "   " },
        { message: "x".repeat(501) },
        { amountInCents: 0 },
        { amountInCents: 1.5 },
        { userId: " " },
        { createdAt: new Date("nope") },
        { readAt: new Date(valid.createdAt.getTime() - 1) },
    ];
    for (const override of cases) {
        assert.throws(() => Notification.restore({ ...valid, ...override }), DomainValidationError);
    }
    assert.equal(Notification.restore({ ...valid, message: "x".repeat(500) }).message.length, 500);
});

void test("R1: toProps y restore son inversos", () => {
    const read = Notification.create(props({ createdAt: new Date("2030-01-01T00:00:00.000Z") })).markRead(
        new Date("2030-01-03T00:00:00.000Z"),
    );
    assert.deepEqual(Notification.restore(read.toProps()).toProps(), read.toProps());
});

const REMINDER = {
    id: "n1",
    userId: "u1",
    accountId: "a1",
    cutOffDate: "2026-12-15",
    amountInCents: 125_000,
    message:
        "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
};

void test("R7: createCardCutOffReminder fija el tipo, deja los campos de liquidacion en null y es leible", () => {
    const reminder = Notification.createCardCutOffReminder(REMINDER);
    assert.equal(reminder.type, NotificationType.CARD_CUTOFF_REMINDER);
    assert.deepEqual(
        [reminder.settlementId, reminder.groupId, reminder.historyEntryId, reminder.actorUserId],
        [null, null, null, null],
    );
    assert.deepEqual([reminder.accountId, reminder.cutOffDate], ["a1", "2026-12-15"]);
    assert.deepEqual(
        Notification.restore(reminder.markRead(new Date(reminder.createdAt.getTime() + 1)).toProps()).readAt?.getTime(),
        reminder.createdAt.getTime() + 1,
    );
});

void test("R10: restore rechaza filas que mezclan liquidacion y corte", () => {
    const reminder = Notification.createCardCutOffReminder(REMINDER).toProps();
    const settlement = Notification.create(props()).toProps();
    const bad = [
        { ...reminder, accountId: null },
        { ...reminder, cutOffDate: null },
        { ...reminder, cutOffDate: "2026-02-30" },
        { ...reminder, settlementId: "s1" },
        { ...reminder, actorUserId: "u2" },
        { ...settlement, accountId: "a1" },
        { ...settlement, cutOffDate: "2026-12-15" },
        { ...settlement, settlementId: null },
        { ...settlement, historyEntryId: null },
    ];
    for (const row of bad) assert.throws(() => Notification.restore(row), DomainValidationError);
    assert.throws(
        () => Notification.createCardCutOffReminder({ ...REMINDER, amountInCents: 0 }),
        DomainValidationError,
    );
});

void test("R7: cardCutOffMessage formatea fecha dd/mm/aaaa, monto con miles y dias restantes", () => {
    const base = { accountName: "Visa", cutOffDate: "2026-12-15", daysUntilCutOff: 3, balanceInCents: 125_000 };
    assert.equal(cardCutOffMessage(base), REMINDER.message);
    assert.match(cardCutOffMessage({ ...base, daysUntilCutOff: 1 }), /\(en 1 día\)/);
    assert.match(cardCutOffMessage({ ...base, daysUntilCutOff: 0 }), /\(hoy\)/);
    assert.match(cardCutOffMessage({ ...base, balanceInCents: 5 }), /Saldo usado: \$0\.05\./);
    assert.match(cardCutOffMessage({ ...base, balanceInCents: 123_456_789 }), /Saldo usado: \$1,234,567\.89\./);
    assert.match(cardCutOffMessage({ ...base, balanceInCents: 100_000 }), /Saldo usado: \$1,000\.00\./);
});

void test("R7: cardCutOffMessage recorta un nombre largo para no pasar de 500 caracteres", () => {
    const message = cardCutOffMessage({
        accountName: "N".repeat(900),
        cutOffDate: "2026-12-15",
        daysUntilCutOff: 3,
        balanceInCents: 125_000,
    });
    assert.equal(message.length, 500);
    assert.ok(message.includes("…"));
    assert.ok(message.endsWith("Paga a tiempo para evitar intereses."));
    assert.doesNotThrow(() => Notification.createCardCutOffReminder({ ...REMINDER, message }));
});

void test("N104 R23: el aviso de novedad lleva mensaje fijo, sin monto ni referencias y con la fecha de publicación", () => {
    const publishedAt = new Date("2030-01-02T00:00:00.000Z");
    const notice = Notification.createForReleaseNote({ id: "n1", userId: "u1", releaseNoteId: "r1", publishedAt });
    assert.equal(notice.type, NotificationType.RELEASE_NOTE);
    assert.equal(notice.message, "Hay novedades en la app. Toca para verlas.");
    assert.equal(notice.createdAt, publishedAt);
    assert.equal(notice.isRead(), false);
    assert.equal(notice.amountInCents, null);
    const { releaseNoteId, id, userId, type, message, createdAt, ...rest } = notice.toProps();
    assert.equal(releaseNoteId, "r1");
    assert.deepEqual([id, userId, type, message, createdAt], ["n1", "u1", notice.type, notice.message, publishedAt]);
    assert.deepEqual(
        Object.values(rest).filter((value) => value !== null),
        [],
    );

    const settlement = Notification.create(props()).toProps();
    for (const row of [
        { ...notice.toProps(), amountInCents: 100 },
        { ...notice.toProps(), releaseNoteId: null },
        { ...notice.toProps(), accountId: "a1" },
        { ...settlement, releaseNoteId: "r1" },
        { ...settlement, amountInCents: null },
    ]) {
        assert.throws(() => Notification.restore(row), DomainValidationError);
    }
});
