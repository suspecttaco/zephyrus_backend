import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { JobContext, JobData } from "../src/application/job-queue.js";
import { PAYMENT_REMINDER_JOB, paymentReminderJobId } from "../src/application/payment-reminder-job.js";
import {
    createPaymentReminderHandler,
    type PaymentReminderDeps,
} from "../src/application/use-cases/notifications/process-payment-reminders.js";
import { SchedulePaymentReminders } from "../src/application/use-cases/notifications/schedule-payment-reminders.js";
import { PreferencesTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import type { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { Movement } from "../src/domain/entities/movement.js";
import { RecurringPayment } from "../src/domain/entities/recurring-payment.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { AccountType, MovementType, NotificationType, RecurringFrequency } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { RecordingQueue, at, cutoffWorld } from "./support/card-cutoff-support.js";

const NOW = at("2026-12-15");
const day = (iso: string): CivilDate => parseCivilIso(iso) ?? assert.fail(iso);
const ACK = { outcome: "ack" };

const jobOf = (data: JobData): JobContext => ({
    id: "job",
    name: PAYMENT_REMINDER_JOB,
    data,
    attempt: 1,
    maxAttempts: 3,
    enqueuedAt: NOW,
});

async function setup(overrides: Partial<PaymentReminderDeps> = {}) {
    const world = await cutoffWorld();
    const { repos, DEMO_USER_ID } = world;
    const deps: PaymentReminderDeps = {
        users: repos.userRepository,
        accounts: repos.accountRepository,
        movements: repos.movementRepository,
        purchases: repos.installmentPurchaseRepository,
        recurringPayments: repos.recurringPaymentRepository,
        notifications: repos.notificationRepository,
        preferences: repos.userPreferencesRepository,
        zones: new PreferencesTimeZoneResolver(repos.userPreferencesRepository),
        personalDebts: repos.personalDebtRepository,
        contacts: repos.contactRepository,
        householdDebts: repos.householdDebtRepository,
        memberships: repos.groupMembershipRepository,
        groups: repos.groupRepository,
        unitOfWork: repos.unitOfWork,
        now: () => NOW,
        ...overrides,
    };
    const handler = createPaymentReminderHandler(deps);
    const run = (userId: string = DEMO_USER_ID) => handler(jobOf({ userId }));
    const inbox = async (userId: string = DEMO_USER_ID) =>
        (await repos.notificationRepository.search({ userId, page: 1, limit: 50 })).items;
    const prefer = (patch: Parameters<UserPreferences["apply"]>[0], userId: string = DEMO_USER_ID) =>
        repos.userPreferencesRepository.save(UserPreferences.empty(userId).apply(patch, NOW).preferences);
    const charge = async (card: Account, cents: number, date: string) => {
        await repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: card.id,
                type: MovementType.EXPENSE,
                amountInCents: cents,
                description: "Compra",
                date: new Date(`${date}T18:00:00Z`),
            }),
        );
    };
    const pay = async (card: Account, cents: number) => {
        const debit = await world.card(null, { type: AccountType.DEBIT });
        card.applyMovement(MovementType.INCOME, Money.fromCents(cents));
        await repos.accountRepository.save(card);
        await repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: debit.id,
                destinationAccountId: card.id,
                type: MovementType.TRANSFER,
                amountInCents: cents,
                description: "Pago",
                date: new Date("2026-12-10T18:00:00Z"),
            }),
        );
    };
    const installment = async (card: Account, monthly: number, chargeDay: number) => {
        const purchase = InstallmentPurchase.create({
            id: randomUUID(),
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: monthly * 6,
            totalInstallments: 6,
            monthlyPaymentInCents: monthly,
            schedule: { chargeDay, today: day("2026-12-01"), cycle: null },
        });
        await repos.installmentPurchaseRepository.save(purchase);
        return purchase;
    };
    const recurring = async (
        fields: { frequency?: RecurringFrequency; payDay: number; name?: string },
        accountId: string,
    ) => {
        const payment = RecurringPayment.create({
            id: randomUUID(),
            userId: DEMO_USER_ID,
            name: fields.name ?? "Renta",
            amountInCents: 50_000,
            frequency: fields.frequency ?? RecurringFrequency.MONTHLY,
            payDay: fields.payDay,
            payMonth: null,
            startDate: day("2026-01-01"),
            accountId,
            category: null,
            processingDays: 0,
        });
        await repos.recurringPaymentRepository.save(payment);
        return payment;
    };
    return { ...world, deps, handler, run, inbox, prefer, charge, pay, installment, recurring };
}

// Corte el día 5 con 20 días para pagar: el estado cerrado del 05/12 vence el 25/12, a 10 días de hoy.
const statementCard = async (world: Awaited<ReturnType<typeof setup>>, spent = 10_000) => {
    const card = await world.card(5, { spent, paymentDueDays: 20 });
    await world.charge(card, spent, "2026-12-01");
    return card;
};

void test("N65 R4: fecha límite con el monto por pagar, y nada si la ventana no alcanza", async () => {
    const world = await setup();
    const card = await statementCard(world);
    await world.run();
    assert.equal((await world.inbox()).length, 0);
    await world.prefer({ reminderLeadDays: 10 });
    assert.deepEqual(await world.run(), ACK);
    const [reminder] = await world.inbox();
    assert.equal(reminder.type, NotificationType.CARD_PAYMENT_REMINDER);
    assert.equal(reminder.accountId, card.id);
    assert.equal(reminder.dueDate, "2026-12-25");
    assert.equal(reminder.amountInCents, 10_000);
    assert.match(reminder.message, /Visa es el 25\/12\/2026 \(en 10 días\)\. Te falta pagar \$100\.00/);
    assert.equal(reminder.createdAt.getTime(), NOW.getTime());
});

void test("N65 R4: un pago parcial deja el resto, uno total no avisa y sin días de pago tampoco", async () => {
    const world = await setup();
    await world.prefer({ reminderLeadDays: 30 });
    const partial = await statementCard(world);
    await world.pay(partial, 4_000);
    const paid = await statementCard(world);
    await world.pay(paid, 10_000);
    const noTerm = await world.card(5, { spent: 3_000 });
    await world.charge(noTerm, 3_000, "2026-12-01");
    await world.run();
    const reminders = await world.inbox();
    assert.deepEqual(
        reminders.map((item) => [item.accountId, item.amountInCents]),
        [[partial.id, 6_000]],
    );
});

void test("N65 R4: si la franja de movimientos desborda se omiten los de tarjeta y se registra, sin frenar el resto", async () => {
    const warnings: string[] = [];
    const world = await setup({
        maxStatementMovements: 0,
        logger: { warn: (event: string) => warnings.push(event) } as unknown as NonNullable<
            PaymentReminderDeps["logger"]
        >,
    });
    await world.prefer({ reminderLeadDays: 30 });
    const card = await statementCard(world);
    await world.recurring({ payDay: 16 }, card.id);
    await world.run();
    assert.deepEqual(warnings, ["payment_reminder_skipped"]);
    assert.deepEqual(
        (await world.inbox()).map((item) => item.type),
        [NotificationType.RECURRING_PAYMENT_REMINDER],
    );
});

void test("N65 R5, R6: sin día de corte, un aviso por tarjeta y fecha con la suma; con corte no hay aviso propio", async () => {
    const world = await setup();
    await world.prefer({ reminderLeadDays: 7 });
    const card = await world.card(null);
    await world.installment(card, 1_000, 18);
    await world.installment(card, 250, 18);
    await world.installment(card, 700, 20);
    await world.installment(card, 900, 28);
    const withCutOff = await world.card(5);
    await world.installment(withCutOff, 5_000, 18);
    await world.run();
    const reminders = (await world.inbox()).map((item) => [
        item.type,
        item.accountId,
        item.dueDate,
        item.amountInCents,
    ]);
    assert.deepEqual(
        reminders.sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
        [
            [NotificationType.INSTALLMENT_CHARGE_REMINDER, card.id, "2026-12-18", 1_250],
            [NotificationType.INSTALLMENT_CHARGE_REMINDER, card.id, "2026-12-20", 700],
        ],
    );
});

void test("N65 R7: próxima ocurrencia sin confirmar; una confirmada antes del barrido no avisa", async () => {
    const world = await setup();
    const account = await world.card(null, { type: AccountType.DEBIT });
    const rent = await world.recurring({ payDay: 16 }, account.id);
    const gym = await world.recurring({ payDay: 17, name: "Gym" }, account.id);
    await world.repos.movementRepository.save(
        Movement.create({
            id: randomUUID(),
            accountId: account.id,
            type: MovementType.EXPENSE,
            amountInCents: 50_000,
            description: "Gym",
            recurringPaymentId: gym.id,
            occurrenceDate: day("2026-12-17"),
        }),
    );
    await world.run();
    const [reminder, ...rest] = await world.inbox();
    assert.deepEqual(rest, []);
    assert.equal(reminder.recurringPaymentId, rent.id);
    assert.equal(reminder.accountId, account.id);
    assert.equal(reminder.dueDate, "2026-12-16");
    assert.equal(reminder.amountInCents, 50_000);
});

void test("N65 R7: un semanal con 30 días de antelación genera solo la próxima", async () => {
    const world = await setup();
    await world.prefer({ reminderLeadDays: 30 });
    const account = await world.card(null, { type: AccountType.DEBIT });
    await world.recurring({ payDay: 3, frequency: RecurringFrequency.WEEKLY }, account.id);
    await world.run();
    assert.deepEqual(
        (await world.inbox()).map((item) => item.dueDate),
        ["2026-12-16"],
    );
});

void test("N65 R2: cada interruptor apagado omite solo su fuente", async () => {
    const world = await setup();
    await world.prefer({
        reminderLeadDays: 30,
        cardPaymentReminders: false,
        installmentChargeReminders: false,
        recurringPaymentReminders: false,
    });
    const card = await statementCard(world);
    const loose = await world.card(null);
    await world.installment(loose, 100, 18);
    await world.recurring({ payDay: 16 }, card.id);
    await world.run();
    assert.equal((await world.inbox()).length, 0);
    await world.prefer({ reminderLeadDays: 30, cardPaymentReminders: false, installmentChargeReminders: false });
    await world.run();
    assert.deepEqual(
        (await world.inbox()).map((item) => item.type),
        [NotificationType.RECURRING_PAYMENT_REMINDER],
    );
});

void test("N65 R14: repetir, correr a la vez o cambiar la antelación no duplica; otra fecha sí avisa", async () => {
    const world = await setup();
    const account = await world.card(null, { type: AccountType.DEBIT });
    await world.recurring({ payDay: 16 }, account.id);
    await Promise.all([world.run(), world.run()]);
    await world.prefer({ reminderLeadDays: 20 });
    await world.run();
    assert.equal((await world.inbox()).length, 1);
    const next = createPaymentReminderHandler({ ...world.deps, now: () => at("2027-01-10") });
    await next(jobOf({ userId: world.DEMO_USER_ID }));
    assert.deepEqual((await world.inbox()).map((item) => item.dueDate).sort(), ["2026-12-16", "2027-01-16"]);
});

void test("N65 R16: cuenta eliminada, inexistente o borrada mientras corre el trabajo no recibe avisos", async () => {
    let gone = false;
    const base = await setup();
    const account = await base.card(null, { type: AccountType.DEBIT });
    await base.recurring({ payDay: 16 }, account.id);
    const user = await base.repos.userRepository.findById(base.DEMO_USER_ID);
    assert.ok(user);
    const racing = createPaymentReminderHandler({
        ...base.deps,
        users: {
            findById: (id) => base.repos.userRepository.findById(id),
            findByIds: (ids) => base.repos.userRepository.findByIds(ids),
            findByIdForUpdate: () => {
                gone = true;
                return Promise.resolve(user.anonymize(NOW, "unusable"));
            },
        },
    });
    assert.deepEqual(await racing(jobOf({ userId: base.DEMO_USER_ID })), ACK);
    assert.equal(gone, true);
    await base.repos.userRepository.save(user.anonymize(NOW, "unusable"));
    assert.deepEqual(await base.run(), ACK);
    assert.deepEqual(await base.run(randomUUID()), ACK);
    assert.equal((await base.inbox()).length, 0);
});

void test("N65 R15: un payload inválido se rechaza sin reintento", async () => {
    const { handler } = await setup();
    const payloads: JobData[] = [{}, { userId: 5 }, { userId: "nope" }];
    for (const data of payloads) {
        const result = await handler(jobOf(data));
        assert.equal(result.outcome, "nack", JSON.stringify(data));
    }
});

async function sweep(batch = 1) {
    const world = await setup();
    const queue = new RecordingQueue();
    const failures: string[] = [];
    const scheduler = new SchedulePaymentReminders(
        world.repos.userRepository,
        queue,
        { batch, enqueueTimeoutMs: 200 },
        (name) => failures.push(name),
    );
    return { ...world, queue, scheduler, failures };
}

void test("N65 R15: el barrido encola por lotes un trabajo por cuenta viva, con jobId por usuario y día", async () => {
    const { repos, queue, scheduler, DEMO_USER_ID, OTHER_USER_ID } = await sweep();
    const report = await scheduler.execute({ now: NOW });
    assert.deepEqual(report, { found: 2, enqueued: 2, duplicates: 0, failed: 0 });
    assert.deepEqual(
        queue.recorded.map((job) => job.options),
        [DEMO_USER_ID, OTHER_USER_ID].sort().map((id) => ({
            jobId: paymentReminderJobId(id, NOW),
            releaseOnComplete: true,
        })),
    );
    assert.equal(paymentReminderJobId("u", NOW), "reminders-u-2026-12-15");
    const other = await repos.userRepository.findById(OTHER_USER_ID);
    assert.ok(other);
    await repos.userRepository.save(other.anonymize(NOW, "unusable"));
    assert.deepEqual(await repos.userRepository.findActiveIds({ afterId: null, limit: 10 }), [DEMO_USER_ID]);
});

void test("N65 R15: con la cola caída cuenta los fallos, no lanza y el siguiente ciclo recupera", async () => {
    const { queue, scheduler, failures } = await sweep(200);
    queue.down = true;
    assert.deepEqual(await scheduler.execute({ now: NOW }), { found: 2, enqueued: 0, duplicates: 0, failed: 2 });
    assert.equal(failures.length, 2);
    queue.down = false;
    assert.equal((await scheduler.execute({ now: NOW })).enqueued, 2);
});
