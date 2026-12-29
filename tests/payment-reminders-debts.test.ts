import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DataIntegrityError } from "../src/domain/errors.js";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { Account } from "../src/domain/entities/account.js";
import { Contact } from "../src/domain/entities/contact.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { HouseholdDebt } from "../src/domain/entities/household-debt.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import {
    AccountType,
    GroupRole,
    NotificationType,
    PersonalDebtCancelReason,
    PersonalDebtOrigin,
} from "../src/domain/enums.js";
import { at, cutoffWorld } from "./support/card-cutoff-support.js";
import { remindUser, reminderDeps } from "./support/payment-reminders.js";

const NOW = at("2026-12-15");
const day = (iso: string): CivilDate => parseCivilIso(iso) ?? assert.fail(iso);

async function setup() {
    const world = await cutoffWorld();
    const { repos, DEMO_USER_ID: ana, OTHER_USER_ID: beto } = world;
    const deps = reminderDeps(repos, { now: () => NOW });
    const run = (userId: string) => remindUser(deps, { userId });
    const inbox = async (userId: string) =>
        (await repos.notificationRepository.search({ userId, page: 1, limit: 50 })).items;
    const prefer = (userId: string, patch: Parameters<UserPreferences["apply"]>[0]) =>
        repos.userPreferencesRepository.save(UserPreferences.empty(userId).apply(patch, NOW).preferences);
    const account = Account.create({ id: randomUUID(), userId: ana, name: "Banco", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    const contact = Contact.create({ id: randomUUID(), ownerUserId: ana, name: "Primo", now: NOW });
    await repos.contactRepository.save(contact);
    const personal = async (dueDate: string | null, installments?: { charged: number }) => {
        const debt = PersonalDebt.create({
            id: randomUUID(),
            creditorUserId: ana,
            contactId: contact.id,
            concept: "concepto reservado",
            amountInCents: 900,
            origin: installments ? PersonalDebtOrigin.INSTALLMENT_PURCHASE : PersonalDebtOrigin.MOVEMENT,
            movementId: installments ? null : randomUUID(),
            purchaseId: installments ? randomUUID() : null,
            installmentCount: installments ? 3 : null,
            chargedInstallments: installments?.charged ?? null,
            creditorAccountId: account.id,
            date: NOW,
            dueDate: dueDate === null ? null : day(dueDate),
            now: NOW,
        });
        await repos.personalDebtRepository.save(debt);
        return debt;
    };
    const home = Group.create({ id: randomUUID(), name: "Casa", createdBy: ana });
    await repos.groupRepository.save(home);
    for (const [userId, role] of [
        [ana, GroupRole.GROUP_ADMIN],
        [beto, GroupRole.MEMBER],
    ] as const) {
        await repos.groupMembershipRepository.save(new GroupMembership({ groupId: home.id, userId, role }));
    }
    const household = async (dueDate: string | null, amountInCents = 2_500) => {
        const debt = HouseholdDebt.create({
            id: randomUUID(),
            groupId: home.id,
            expenseId: randomUUID(),
            creditorUserId: ana,
            debtorUserId: beto,
            createdBy: ana,
            concept: "concepto reservado",
            notes: "nota reservada",
            amountInCents,
            dueDate: dueDate === null ? null : day(dueDate),
            now: NOW,
        });
        await repos.householdDebtRepository.save(debt);
        return debt;
    };
    const nameOf = async (userId: string) => (await repos.userRepository.findById(userId))?.name ?? "";
    return { ...world, ana, beto, deps, run, inbox, prefer, contact, personal, household, home, account, nameOf };
}

void test("N65 R8, R10: el acreedor recibe lo exigible o, si es cero, el saldo, sin el concepto", async () => {
    const world = await setup();
    const plain = await world.personal("2026-12-18");
    await world.repos.personalDebtRepository.save(plain.applyCollection(400, NOW));
    const dueNow = await world.personal("2026-12-16", { charged: 1 });
    const notYetDue = await world.personal("2026-12-17", { charged: 0 });
    await world.run(world.ana);
    const found = (await world.inbox(world.ana))
        .map((item) => [item.type, item.personalDebtId, item.dueDate, item.amountInCents])
        .sort((a, b) => String(a[2]).localeCompare(String(b[2])));
    const type = NotificationType.DEBT_COLLECTION_REMINDER;
    assert.deepEqual(found, [
        [type, dueNow.id, "2026-12-16", 300],
        [type, notYetDue.id, "2026-12-17", 900],
        [type, plain.id, "2026-12-18", 500],
    ]);
    const messages = (await world.inbox(world.ana)).map((item) => item.message).join(" ");
    assert.match(messages, /por cobrar \$5\.00 a Primo; la deuda vence el 18\/12\/2026 \(en 3 días\)/);
    assert.doesNotMatch(messages, /reservad/);
    assert.equal((await world.inbox(world.beto)).length, 0);
});

void test("N65 R8, R2: sin fecha, saldada, anulada, fuera de ventana o con el interruptor apagado no avisa", async () => {
    const world = await setup();
    await world.personal(null);
    await world.personal("2026-12-19");
    await world.personal("2026-12-14");
    const settled = await world.personal("2026-12-16");
    await world.repos.personalDebtRepository.save(settled.applyCollection(900, NOW));
    const cancelled = await world.personal("2026-12-16");
    await world.repos.personalDebtRepository.save(cancelled.cancel(PersonalDebtCancelReason.CREDITOR, NOW));
    await world.run(world.ana);
    assert.equal((await world.inbox(world.ana)).length, 0);
    await world.personal("2026-12-16");
    await world.household("2026-12-16");
    await world.prefer(world.ana, { debtReminders: false });
    await world.run(world.ana);
    assert.equal((await world.inbox(world.ana)).length, 0);
});

void test("N65 R9, R10: deudor y acreedor reciben cada uno el suyo según sus preferencias", async () => {
    const world = await setup();
    const debt = await world.household("2026-12-20");
    await world.prefer(world.beto, { reminderLeadDays: 5 });
    await world.prefer(world.ana, { reminderLeadDays: 4 });
    await world.run(world.ana);
    await world.run(world.beto);
    assert.equal((await world.inbox(world.ana)).length, 0);
    const [owed] = await world.inbox(world.beto);
    assert.deepEqual(
        [owed.type, owed.householdDebtId, owed.groupId, owed.dueDate, owed.amountInCents],
        [NotificationType.DEBT_PAYMENT_REMINDER, debt.id, world.home.id, "2026-12-20", 2_500],
    );
    assert.ok(owed.message.includes(`por pagar $25.00 a ${await world.nameOf(world.ana)}; la deuda vence el`));
    assert.doesNotMatch(owed.message, /reservad/);

    await world.prefer(world.ana, { reminderLeadDays: 5 });
    await world.run(world.ana);
    const [collect] = await world.inbox(world.ana);
    assert.equal(collect.type, NotificationType.DEBT_COLLECTION_REMINDER);
    assert.ok(collect.message.includes(`por cobrar $25.00 a ${await world.nameOf(world.beto)};`));
});

void test("N65 R9: disputadas, saldadas, anuladas, sin fecha y las de un hogar eliminado no avisan", async () => {
    const world = await setup();
    await world.household(null);
    const disputed = await world.household("2026-12-16");
    await world.repos.householdDebtRepository.save(disputed.dispute("no", NOW));
    const settled = await world.household("2026-12-16");
    await world.repos.householdDebtRepository.save(settled.applyCollection(2_500, NOW));
    const cancelled = await world.household("2026-12-16");
    await world.repos.householdDebtRepository.save(cancelled.cancel(NOW));
    await world.run(world.beto);
    assert.equal((await world.inbox(world.beto)).length, 0);
    await world.household("2026-12-16");
    await world.repos.groupRepository.softDelete(world.home.id, new Date());
    await world.run(world.beto);
    assert.equal((await world.inbox(world.beto)).length, 0);
});

void test("N65 R14: en una deuda, otra fecha avisa de nuevo y la anterior se conserva", async () => {
    const world = await setup();
    const personal = await world.personal("2026-12-16");
    const household = await world.household("2026-12-16");
    await world.run(world.ana);
    await world.run(world.ana);
    assert.equal((await world.inbox(world.ana)).length, 2);
    await world.repos.personalDebtRepository.save(personal.withDueDate(day("2026-12-17"), NOW));
    await world.repos.householdDebtRepository.save(household.withDueDate(day("2026-12-18"), NOW));
    await world.run(world.ana);
    assert.deepEqual((await world.inbox(world.ana)).map((item) => item.dueDate).sort(), [
        "2026-12-16",
        "2026-12-16",
        "2026-12-17",
        "2026-12-18",
    ]);
});

void test("N65 R2: la ventana se cuenta desde el día civil de la zona del usuario", async () => {
    const world = await setup();
    await world.personal("2026-12-15");
    const deps = reminderDeps(world.repos, { now: () => new Date("2026-12-16T06:30:00Z") });
    await world.prefer(world.ana, { timeZone: "America/Mexico_City" });
    await remindUser(deps, { userId: world.ana });
    assert.equal((await world.inbox(world.ana)).length, 0);
    await world.prefer(world.ana, { timeZone: "America/Mazatlan" });
    await remindUser(deps, { userId: world.ana });
    const [reminder] = await world.inbox(world.ana);
    assert.match(reminder.message, /15\/12\/2026 \(hoy\)/);
});

void test("N65 R6: una compra a plazos cancelada no genera aviso de cargo", async () => {
    const world = await setup();
    const card = await world.card(null);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
        schedule: { chargeDay: 16, today: day("2026-12-01"), cycle: null },
    });
    purchase.cancel();
    await world.repos.installmentPurchaseRepository.save(purchase);
    await world.run(world.ana);
    assert.equal(purchase.isActive, false);
    assert.equal((await world.inbox(world.ana)).length, 0);
});

void test("N65 R15: el último intento fallido se confirma y no deja al usuario bloqueado todo el día", async () => {
    const world = await setup();
    await world.personal("2026-12-16");
    const warnings: unknown[] = [];
    const logger = { warn: (event: string, fields: unknown) => warnings.push([event, fields]) };
    const deps = reminderDeps(world.repos, {
        now: () => NOW,
        logger: logger as unknown as NonNullable<Parameters<typeof reminderDeps>[1]>["logger"],
        notifications: {
            createMany: () =>
                Promise.reject(
                    new DataIntegrityError("base caida", { cause: { sqlState: "23514", constraint: "ck_prueba" } }),
                ),
        },
    });
    await assert.rejects(remindUser(deps, { userId: world.ana }, 2), /base caida/);
    assert.deepEqual(warnings, []);
    assert.deepEqual(await remindUser(deps, { userId: world.ana }, 3), { outcome: "ack" });
    assert.deepEqual(warnings, [
        [
            "payment_reminder_skipped",
            {
                userId: world.ana,
                reason: "attempts_exhausted",
                error: "DataIntegrityError",
                sqlState: "23514",
                constraint: "ck_prueba",
            },
        ],
    ]);
});
