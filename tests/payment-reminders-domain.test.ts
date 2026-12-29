import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { Notification, type ReminderSource } from "../src/domain/entities/notification.js";
import { NotificationType, type ReminderNotificationType } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { reminderMessage } from "../src/domain/notification-message.js";
import { cardPaymentReminder, isWithinLead, recurringPaymentReminder } from "../src/domain/payment-reminders.js";
import { todayIn } from "../src/application/business-date.js";

const day = (iso: string): CivilDate => parseCivilIso(iso) ?? assert.fail(iso);

void test("N65 R2: la ventana incluye hoy y hoy + antelación, sin fechas pasadas, también a fin de mes", () => {
    const today = day("2026-12-30");
    assert.equal(isWithinLead(today, today, 0), true);
    assert.equal(isWithinLead(today, day("2026-12-31"), 0), false);
    assert.equal(isWithinLead(today, day("2026-12-29"), 30), false);
    assert.equal(isWithinLead(today, day("2027-01-29"), 30), true);
    assert.equal(isWithinLead(today, day("2027-01-30"), 30), false);
});

void test("N65 R2: hoy es el día civil en la zona del usuario", () => {
    const instant = new Date("2026-12-16T06:30:00Z");
    const window = (zone: string) => ({ today: todayIn(instant, zone), leadDays: 0 });
    const card = { id: randomUUID(), name: "Visa" };
    const statement = { dueDate: day("2026-12-15"), payableInCents: 100 };
    assert.equal(cardPaymentReminder(window("America/Mazatlan"), card, statement)?.dueDate, "2026-12-15");
    assert.equal(cardPaymentReminder(window("America/Mexico_City"), card, statement), null);
});

void test("N65 R10: cada mensaje dice qué es, el monto, la fecha y los días que faltan", () => {
    const input = { name: "Visa", amountInCents: 123_456, dueDate: "2026-12-18", daysUntilDue: 3 };
    assert.equal(
        reminderMessage(NotificationType.CARD_PAYMENT_REMINDER, input),
        "La fecha límite de pago de tu tarjeta Visa es el 18/12/2026 (en 3 días). Te falta pagar $1,234.56.",
    );
    assert.equal(
        reminderMessage(NotificationType.INSTALLMENT_CHARGE_REMINDER, { ...input, daysUntilDue: 0 }),
        "El 18/12/2026 (hoy) se cargan mensualidades por $1,234.56 a tu tarjeta Visa.",
    );
    assert.equal(
        reminderMessage(NotificationType.RECURRING_PAYMENT_REMINDER, { ...input, name: "Renta", daysUntilDue: 1 }),
        "Tu pago recurrente Renta por $1,234.56 toca el 18/12/2026 (en 1 día).",
    );
    for (const type of [NotificationType.DEBT_PAYMENT_REMINDER, NotificationType.DEBT_COLLECTION_REMINDER] as const) {
        const message = reminderMessage(type, { ...input, name: "Beto" });
        for (const part of ["Beto", "$1,234.56", "18/12/2026", "en 3 días"]) {
            assert.ok(message.includes(part), `${type}: ${part}`);
        }
    }
});

void test("N65 R10: un nombre larguísimo se recorta y el mensaje cabe en 500 caracteres", () => {
    const reminder = recurringPaymentReminder(
        { today: day("2026-12-15"), leadDays: 3 },
        { id: randomUUID(), name: "x".repeat(900), accountId: randomUUID(), amountInCents: 100 },
        day("2026-12-18"),
    );
    assert.equal(reminder?.message.length, 500);
    assert.match(reminder.message, /x… por \$1\.00 toca el 18\/12\/2026/);
});

const build = (type: ReminderNotificationType, source: ReminderSource, dueDate = "2026-12-18"): Notification =>
    Notification.createPaymentReminder({
        ...source,
        id: randomUUID(),
        userId: randomUUID(),
        type,
        dueDate,
        amountInCents: 100,
        message: "aviso",
    });

void test("N65 R14: cada tipo de recordatorio admite solo su fuente y arma la clave tipo:fuente:fecha", () => {
    const id = randomUUID();
    const other = randomUUID();
    const valid: [ReminderNotificationType, ReminderSource, string][] = [
        [NotificationType.CARD_PAYMENT_REMINDER, { accountId: id }, id],
        [NotificationType.INSTALLMENT_CHARGE_REMINDER, { accountId: id }, id],
        [NotificationType.RECURRING_PAYMENT_REMINDER, { recurringPaymentId: id, accountId: other }, id],
        [NotificationType.DEBT_PAYMENT_REMINDER, { householdDebtId: id, groupId: other }, id],
        [NotificationType.DEBT_COLLECTION_REMINDER, { householdDebtId: id, groupId: other }, id],
        [NotificationType.DEBT_COLLECTION_REMINDER, { personalDebtId: id }, id],
    ];
    for (const [type, source, sourceId] of valid) {
        const reminder = build(type, source);
        assert.equal(reminder.originKey, `${type}:${sourceId}:2026-12-18`);
        assert.equal(reminder.dueDate, "2026-12-18");
        assert.equal(reminder.actorUserId, null);
    }
    const invalid: [ReminderNotificationType, ReminderSource][] = [
        [NotificationType.CARD_PAYMENT_REMINDER, {}],
        [NotificationType.CARD_PAYMENT_REMINDER, { accountId: id, groupId: other }],
        [NotificationType.RECURRING_PAYMENT_REMINDER, { recurringPaymentId: id }],
        [NotificationType.DEBT_PAYMENT_REMINDER, { personalDebtId: id }],
        [NotificationType.DEBT_PAYMENT_REMINDER, { householdDebtId: id }],
        [NotificationType.DEBT_COLLECTION_REMINDER, { personalDebtId: id, householdDebtId: id, groupId: other }],
    ];
    for (const [type, source] of invalid) {
        assert.throws(() => build(type, source), DomainValidationError, `${type} ${JSON.stringify(source)}`);
    }
    assert.throws(
        () => build(NotificationType.CARD_PAYMENT_REMINDER, { accountId: id }, "2026-02-30"),
        DomainValidationError,
    );
    const reminder = build(NotificationType.CARD_PAYMENT_REMINDER, { accountId: id }).toProps();
    for (const patch of [{ cutOffDate: "2026-12-18" }, { actorUserId: id }, { dueDate: null }, { originKey: null }]) {
        assert.throws(
            () => Notification.restore({ ...reminder, ...patch }),
            DomainValidationError,
            JSON.stringify(patch),
        );
    }
    const cutOff = Notification.createCardCutOffReminder({
        id,
        userId: other,
        accountId: id,
        cutOffDate: "2026-12-18",
        amountInCents: 100,
        message: "corte",
    }).toProps();
    assert.throws(() => Notification.restore({ ...cutOff, dueDate: "2026-12-18" }), DomainValidationError);
});
