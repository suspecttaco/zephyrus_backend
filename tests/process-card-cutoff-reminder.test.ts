import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_CUTOFF_JOB } from "../src/application/card-cutoff-job.js";
import type { JobContext, JobData, JobResult } from "../src/application/job-queue.js";
import { createCardCutoffReminderHandler } from "../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { PreferencesTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { Account } from "../src/domain/entities/account.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType, MovementType, NotificationType } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import type { Notification } from "../src/domain/entities/notification.js";
import type { INotificationRepository } from "../src/domain/repositories/notification-repository.js";
import { at, cutoffWorld } from "./support/card-cutoff-support.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

function jobOf(data: JobData): JobContext {
    return {
        id: "job-1",
        name: CARD_CUTOFF_JOB,
        data,
        attempt: 1,
        maxAttempts: 3,
        enqueuedAt: new Date(),
    };
}

async function setup(now = at("2026-12-12")) {
    const world = await cutoffWorld();
    const handler = createCardCutoffReminderHandler({
        zones: fixedTimeZoneResolver(),
        accounts: world.repos.accountRepository,
        preferences: world.repos.userPreferencesRepository,
        purchases: world.repos.installmentPurchaseRepository,
        notifications: world.repos.notificationRepository,
        now: () => now,
    });
    const inbox = async (userId = world.DEMO_USER_ID) =>
        (await world.repos.notificationRepository.search({ userId, page: 1, limit: 50 })).items;
    return { ...world, handler, inbox };
}

const ACK: JobResult = { outcome: "ack" };

void test("R6/R7: caso feliz crea un aviso para el dueno con saldo, fecha y mensaje en espanol", async () => {
    const { card, handler, inbox } = await setup();
    const account = await card(15, { spent: 125_000, name: "Visa" });
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    const [notification] = await inbox();
    assert.equal(notification.type, NotificationType.CARD_CUTOFF_REMINDER);
    assert.equal(notification.userId, account.userId);
    assert.equal(notification.accountId, account.id);
    assert.equal(notification.cutOffDate, "2026-12-15");
    assert.equal(notification.amountInCents, 125_000);
    assert.equal(notification.settlementId, null);
    assert.equal(
        notification.message,
        "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
    );
    assert.equal(notification.createdAt.getTime(), at("2026-12-12").getTime());
});

void test("R6/R12: solo el dueno recibe el aviso, nunca otro usuario", async () => {
    const { card, handler, inbox, OTHER_USER_ID } = await setup();
    const theirs = await card(15, { spent: 5_000, userId: OTHER_USER_ID });
    await handler(jobOf({ accountId: theirs.id, cutOffDate: "2026-12-15" }));
    assert.equal((await inbox()).length, 0);
    assert.equal((await inbox(OTHER_USER_ID)).length, 1);
});

void test("R6: cuenta borrada, sin corte o no tarjeta se descartan con ack y sin aviso", async () => {
    const { repos, card, handler, inbox } = await setup();
    const deleted = await card(15, { spent: 5_000 });
    await repos.accountRepository.delete(deleted.id);
    assert.deepEqual(await handler(jobOf({ accountId: deleted.id, cutOffDate: "2026-12-15" })), ACK);
    assert.deepEqual(await handler(jobOf({ accountId: randomUUID(), cutOffDate: "2026-12-15" })), ACK);
    const debit = await card(15, { type: AccountType.DEBIT });
    assert.deepEqual(await handler(jobOf({ accountId: debit.id, cutOffDate: "2026-12-15" })), ACK);
    const without = Account.create({
        id: randomUUID(),
        userId: debit.userId,
        name: "Sin corte",
        type: AccountType.CREDIT,
        creditLimitInCents: 10_000,
    });
    await repos.accountRepository.save(without);
    assert.deepEqual(await handler(jobOf({ accountId: without.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);
});

void test("R6: si el dia de corte cambio el aviso de la fecha antigua se descarta", async () => {
    const { repos, card, handler, inbox } = await setup();
    const account = await card(15, { spent: 5_000 });
    const changed = account.update({ name: account.name, cutOffDay: 20 });
    await repos.accountRepository.save(changed);
    await repos.userPreferencesRepository.save(
        UserPreferences.empty(account.userId).apply({ reminderLeadDays: 8 }, at("2026-12-01")).preferences,
    );
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-20" })), ACK);
    assert.equal((await inbox()).length, 1);
});

void test("R6: un job rezagado de un corte ya pasado se descarta", async () => {
    const { card, handler, inbox } = await setup(at("2026-12-16"));
    const account = await card(15, { spent: 5_000 });
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);
});

void test("R6: saldo cero o a favor no genera aviso", async () => {
    const { card, handler, inbox } = await setup();
    const clean = await card(15);
    assert.deepEqual(await handler(jobOf({ accountId: clean.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);
});

void test("R6: payload invalido se rechaza sin reintento", async () => {
    const { handler } = await setup();
    const rejected: JobResult = { outcome: "nack", reason: "invalid payload", retry: false };
    const invalid: JobData[] = [
        {},
        { accountId: "no-uuid", cutOffDate: "2026-12-15" },
        { accountId: randomUUID() },
        { accountId: randomUUID(), cutOffDate: "2026-12-32" },
        { accountId: randomUUID(), cutOffDate: "15/12/2026" },
        { accountId: 5, cutOffDate: "2026-12-15" },
        { accountId: randomUUID(), cutOffDate: 20_261_215 },
    ];
    for (const data of invalid) {
        assert.deepEqual(await handler(jobOf(data)), rejected, JSON.stringify(data));
    }
});

void test("R6/R8: ejecutar el mismo job varias veces deja una sola fila", async () => {
    const { card, handler, inbox } = await setup();
    const account = await card(15, { spent: 5_000 });
    for (let index = 0; index < 3; index += 1) {
        assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    }
    assert.equal((await inbox()).length, 1);
});

void test("R6: un fallo de persistencia se propaga para que la cola reintente", async () => {
    const world = await cutoffWorld();
    let failures = 1;
    const flaky: INotificationRepository = Object.assign(
        Object.create(world.repos.notificationRepository) as INotificationRepository,
        {
            createMany: (notifications: Notification[]) => {
                if (failures > 0) {
                    failures -= 1;
                    return Promise.reject(new Error("db down"));
                }
                return world.repos.notificationRepository.createMany(notifications);
            },
        },
    );
    const handler = createCardCutoffReminderHandler({
        zones: fixedTimeZoneResolver(),
        accounts: world.repos.accountRepository,
        preferences: world.repos.userPreferencesRepository,
        purchases: world.repos.installmentPurchaseRepository,
        notifications: flaky,
        now: () => at("2026-12-12"),
    });
    const account = await world.card(15, { spent: 5_000 });
    const job = jobOf({ accountId: account.id, cutOffDate: "2026-12-15" });
    await assert.rejects(handler(job), /db down/);
    assert.deepEqual(await handler(job), ACK);
    const page = await world.repos.notificationRepository.search({ userId: world.DEMO_USER_ID, page: 1, limit: 10 });
    assert.equal(page.items.length, 1);
});

void test("R8: dos handlers concurrentes sobre el mismo job crean una sola fila", async () => {
    const { card, handler, inbox } = await setup();
    const account = await card(15, { spent: 5_000 });
    const job = jobOf({ accountId: account.id, cutOffDate: "2026-12-15" });
    await Promise.all([handler(job), handler(job)]);
    assert.equal((await inbox()).length, 1);
});

void test("R10: con paymentDueDays el mensaje indica los dias y la fecha limite y la notificacion no gana campos", async () => {
    const { card, handler, inbox } = await setup();
    const account = await card(15, { spent: 125_000, name: "Visa", paymentDueDays: 20 });
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    const [notification] = await inbox();
    assert.equal(
        notification.message,
        "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Después del corte tendrás 20 días para pagar, hasta el 04/01/2027. Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
    );
    assert.deepEqual(Object.keys(notification).sort(), Object.keys(await withoutDays()).sort());
});

async function withoutDays(): Promise<Notification> {
    const { card, handler, inbox } = await setup();
    const account = await card(15, { spent: 5_000 });
    await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" }));
    return (await inbox())[0];
}

void test("R10: sin paymentDueDays el texto de N37 queda intacto", async () => {
    const { card, handler, inbox } = await setup();
    const account = await card(15, { spent: 125_000, name: "Visa" });
    await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" }));
    assert.doesNotMatch((await inbox())[0].message, /para pagar/);
});

void test("R10: los dias editados tras encolar se leen al procesar, incluido borrarlos", async () => {
    const edited = await setup();
    const account = await edited.card(15, { spent: 125_000, name: "Visa", paymentDueDays: 20 });
    await edited.repos.accountRepository.save(account.update({ name: account.name, paymentDueDays: 5 }));
    await edited.handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" }));
    assert.match((await edited.inbox())[0].message, /tendrás 5 días para pagar, hasta el 20\/12\/2026\./);

    const cleared = await setup();
    const other = await cleared.card(15, { spent: 125_000, name: "Visa", paymentDueDays: 20 });
    await cleared.repos.accountRepository.save(other.update({ name: other.name, paymentDueDays: null }));
    await cleared.handler(jobOf({ accountId: other.id, cutOffDate: "2026-12-15" }));
    assert.doesNotMatch((await cleared.inbox())[0].message, /para pagar/);
});

void test("R10: un dia usa singular y el aviso sigue solo para el dueno", async () => {
    const { card, handler, inbox, OTHER_USER_ID } = await setup();
    const theirs = await card(15, { spent: 5_000, userId: OTHER_USER_ID, paymentDueDays: 1 });
    await handler(jobOf({ accountId: theirs.id, cutOffDate: "2026-12-15" }));
    assert.equal((await inbox()).length, 0);
    assert.match((await inbox(OTHER_USER_ID))[0].message, /tendrás 1 día para pagar, hasta el 16\/12\/2026\./);
});

void test("R14: saldo cero con mensualidad por cargar avisa con el total del estado de cuenta; sin ambos no avisa", async () => {
    const { card, handler, inbox, repos } = await setup();
    const empty = await card(15, { spent: 0 });
    assert.deepEqual(await handler(jobOf({ accountId: empty.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);

    const withPurchase = await card(15, { spent: 0, name: "Con msi" });
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: withPurchase.id,
        description: "TV",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
        // Cargo vencido del 15 de noviembre que el barrido aun no aplica: entra en el estado que cierra.
        schedule: { chargeDay: 15, today: { year: 2026, month: 11, day: 1 }, cycle: null },
    });
    await repos.installmentPurchaseRepository.save(purchase);
    assert.deepEqual(await handler(jobOf({ accountId: withPurchase.id, cutOffDate: "2026-12-15" })), ACK);
    const [notification] = await inbox();
    assert.equal(notification.amountInCents, 1_000);
    assert.ok(notification.message.includes("Mensualidades por cargar en este corte: $10.00."));
});

void test("R14: la mensualidad que se carga al abrir el ciclo siguiente no entra en el aviso del corte", async () => {
    const { card, handler, inbox, repos } = await setup();
    const account = await card(15, { spent: 0 });
    await repos.installmentPurchaseRepository.save(
        InstallmentPurchase.create({
            id: randomUUID(),
            accountId: account.id,
            description: "TV",
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
            schedule: { chargeDay: 15, today: { year: 2026, month: 12, day: 1 }, cycle: null },
        }),
    );
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);
});

void test("R14, R25: un saldo a favor mayor que las mensualidades descarta; menor avisa por el neto", async () => {
    const { card, handler, inbox, repos } = await setup();
    const account = await card(15, { spent: 0, paymentDueDays: 20 });
    account.refund(Money.fromCents(5_000));
    await repos.accountRepository.save(account);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: account.id,
        description: "TV",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
        // Cargo vencido del 15 de noviembre que el barrido aun no aplica: entra en el estado que cierra.
        schedule: { chargeDay: 15, today: { year: 2026, month: 11, day: 1 }, cycle: null },
    });
    await repos.installmentPurchaseRepository.save(purchase);
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);

    account.applyMovement(MovementType.EXPENSE, Money.fromCents(5_500));
    await repos.accountRepository.save(account);
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    const [notification] = await inbox();
    assert.equal(notification.amountInCents, 1_500);
    assert.ok(notification.message.includes("tendrás 20 días para pagar"));
    assert.ok(notification.message.includes("Mensualidades por cargar en este corte: $10.00."));
});

void test("R10: la ultima mensualidad con abono parcial avisa por lo que falta, no por la mensualidad completa", async () => {
    const { card, handler, inbox, repos } = await setup();
    const account = await card(15, { spent: 0 });
    await repos.installmentPurchaseRepository.save(
        InstallmentPurchase.restore({
            id: randomUUID(),
            accountId: account.id,
            description: "TV",
            totalAmount: Money.fromCents(3_000),
            totalInstallments: 10,
            paidInstallments: 9,
            advancedInstallments: 0,
            partialPaidInCents: 200,
            monthlyPayment: Money.fromCents(300),
            active: true,
            chargeDay: 15,
            nextChargeDate: { year: 2026, month: 11, day: 15 },
            startDate: new Date(),
            createdAt: new Date(),
        }),
    );
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    const [notification] = await inbox();
    assert.equal(notification.amountInCents, 100);
    assert.ok(notification.message.includes("Mensualidades por cargar en este corte: $1.00."));
});

void test("N81 R11, R14: un job encolado se revalida con la zona vigente: el mismo instante avisa en UTC-7 y se descarta en UTC-6", async () => {
    const world = await cutoffWorld();
    const instant = new Date("2026-12-16T06:30:00Z");
    const handler = createCardCutoffReminderHandler({
        accounts: world.repos.accountRepository,
        preferences: world.repos.userPreferencesRepository,
        purchases: world.repos.installmentPurchaseRepository,
        notifications: world.repos.notificationRepository,
        now: () => instant,
        zones: new PreferencesTimeZoneResolver(world.repos.userPreferencesRepository),
    });
    const inbox = async () =>
        (await world.repos.notificationRepository.search({ userId: world.DEMO_USER_ID, page: 1, limit: 50 })).items;
    const account = await world.card(15, { spent: 10_000 });

    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    assert.equal((await inbox()).length, 0);

    await world.repos.userPreferencesRepository.save(
        UserPreferences.empty(world.DEMO_USER_ID).apply({ timeZone: "America/Mazatlan" }, instant).preferences,
    );
    assert.deepEqual(await handler(jobOf({ accountId: account.id, cutOffDate: "2026-12-15" })), ACK);
    const [notification] = await inbox();
    assert.equal(notification.cutOffDate, "2026-12-15");
    assert.match(notification.message, /corta el 15\/12\/2026 \(hoy\)/);
});

void test("N81 R11: los dias que faltan salen del dia civil del dueno en los bordes 23:59 y 00:00 de UTC-7", async () => {
    const world = await cutoffWorld();
    let current = new Date("2026-12-14T06:59:00Z");
    const handler = createCardCutoffReminderHandler({
        accounts: world.repos.accountRepository,
        preferences: world.repos.userPreferencesRepository,
        purchases: world.repos.installmentPurchaseRepository,
        notifications: world.repos.notificationRepository,
        now: () => current,
        zones: new PreferencesTimeZoneResolver(world.repos.userPreferencesRepository),
    });
    await world.repos.userPreferencesRepository.save(
        UserPreferences.empty(world.DEMO_USER_ID).apply({ timeZone: "America/Mazatlan" }, current).preferences,
    );
    const before = await world.card(15, { spent: 10_000, name: "Antes" });
    const after = await world.card(15, { spent: 10_000, name: "Despues" });
    await handler(jobOf({ accountId: before.id, cutOffDate: "2026-12-15" }));
    current = new Date("2026-12-14T07:00:00Z");
    await handler(jobOf({ accountId: after.id, cutOffDate: "2026-12-15" }));
    const { items } = await world.repos.notificationRepository.search({
        userId: world.DEMO_USER_ID,
        page: 1,
        limit: 5,
    });
    const days = new Map(items.map((item) => [item.accountId, item.message]));
    assert.match(days.get(before.id) ?? "", /\(en 2 días\)/);
    assert.match(days.get(after.id) ?? "", /\(mañana\)|\(en 1 día\)/);
});

void test("N87: el aviso de corte de una cuenta que ya no existe se descarta sin reintento", async () => {
    const { handler, inbox } = await setup();
    assert.deepEqual(await handler(jobOf({ accountId: randomUUID(), cutOffDate: "2026-12-15" })), ACK);
    assert.deepEqual(await inbox(), []);
});

void test("N65 R2, R3: el aviso de corte obedece el interruptor y la antelación del dueño", async () => {
    const { repos, card, handler, inbox, DEMO_USER_ID } = await setup(at("2026-12-12"));
    const account = await card(15, { spent: 5_000 });
    const job = jobOf({ accountId: account.id, cutOffDate: "2026-12-15" });
    const save = (patch: Parameters<UserPreferences["apply"]>[0]) =>
        repos.userPreferencesRepository.save(
            UserPreferences.empty(DEMO_USER_ID).apply(patch, at("2026-12-01")).preferences,
        );

    await save({ cardCutOffReminders: false });
    assert.deepEqual(await handler(job), ACK);
    await save({ reminderLeadDays: 2 });
    assert.deepEqual(await handler(job), ACK);
    assert.equal((await inbox()).length, 0);
    await save({ reminderLeadDays: 3 });
    await handler(job);
    assert.equal((await inbox()).length, 1);
});
