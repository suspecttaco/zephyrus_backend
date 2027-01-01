import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Notification } from "../../src/domain/entities/notification.js";
import { NotificationType, ReleaseNoteStatus, SettlementStatus } from "../../src/domain/enums.js";
import { publishedNote } from "../support/release-note-support.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import { seedSettlement, transitionEntry } from "./settlement-history-contract.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const { CALCULATED_PENDING } = SettlementStatus;

export const BASE_TIME = Date.UTC(2026, 2, 1, 12, 0, 0);
export const minutes = (count: number): Date => new Date(BASE_TIME + count * 60_000);

export async function seedEntry(
    repos: ContractRepositories,
    options: { settlementId?: string; at?: Date } = {},
): Promise<{ settlementId: string; entryId: string; groupId: string; at: Date }> {
    const settlement = options.settlementId === undefined ? await seedSettlement(repos) : undefined;
    const settlementId = options.settlementId ?? settlement?.id ?? "";
    const at = options.at ?? minutes(0);
    const entry = transitionEntry(settlementId, null, CALCULATED_PENDING, { createdAt: at });
    await repos.settlementHistoryRepository.append(entry);
    const stored = settlement ?? (await repos.settlementRepository.findById(settlementId));
    return { settlementId, entryId: entry.id, groupId: stored?.groupId ?? "", at };
}

export function notificationFor(
    seed: { settlementId: string; entryId: string; groupId: string; at: Date },
    userId: string,
    overrides: Partial<{ type: NotificationType; createdAt: Date; message: string }> = {},
): Notification {
    return Notification.create({
        id: randomUUID(),
        userId,
        type: overrides.type ?? NotificationType.SETTLEMENT_CREATED,
        settlementId: seed.settlementId,
        groupId: seed.groupId,
        historyEntryId: seed.entryId,
        actorUserId: userId === DEMO_USER_ID ? OTHER_USER_ID : DEMO_USER_ID,
        amountInCents: 500,
        message: overrides.message ?? "Se creó una liquidación por $5.00.",
        createdAt: overrides.createdAt ?? seed.at,
    });
}

const PAGE = { page: 1, limit: 50 };

export function cutOffReminderFor(
    accountId: string,
    userId: string,
    cutOffDate: string,
    createdAt: Date = minutes(0),
): Notification {
    return Notification.createCardCutOffReminder({
        id: randomUUID(),
        userId,
        accountId,
        cutOffDate,
        amountInCents: 125_000,
        message:
            "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
        createdAt,
    });
}

export function defineNotificationRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`notification repository contract: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R2: createMany inserta, es idempotente por (entrada, usuario) y cuenta solo lo insertado", () =>
            withBackend(async (repos) => {
                const seed = await seedEntry(repos);
                const mine = notificationFor(seed, DEMO_USER_ID);
                const theirs = notificationFor(seed, OTHER_USER_ID);
                assert.equal(await repos.notificationRepository.createMany([]), 0);
                assert.equal(await repos.notificationRepository.createMany([mine]), 1);
                assert.equal(await repos.notificationRepository.createMany([notificationFor(seed, DEMO_USER_ID)]), 0);
                assert.equal(
                    await repos.notificationRepository.createMany([notificationFor(seed, DEMO_USER_ID), theirs]),
                    1,
                );
                const page = await repos.notificationRepository.search({ userId: DEMO_USER_ID, ...PAGE });
                assert.equal(page.total, 1);
                assert.deepEqual(page.items[0].toProps(), mine.toProps());
                assert.equal((await repos.notificationRepository.search({ userId: OTHER_USER_ID, ...PAGE })).total, 1);
            }));

        void test("R2: search devuelve solo las del usuario, de la mas nueva a la mas vieja y desempata por insercion", () =>
            withBackend(async (repos) => {
                const old = await seedEntry(repos, { at: minutes(0) });
                const middle = await seedEntry(repos, { at: minutes(5) });
                const fresh = await seedEntry(repos, { at: minutes(10) });
                const tieA = await seedEntry(repos, { at: minutes(5) });
                const foreign = await seedEntry(repos, { at: minutes(20) });
                const created = [fresh, old, middle, tieA].map((seed) => notificationFor(seed, DEMO_USER_ID));
                for (const notification of created) await repos.notificationRepository.createMany([notification]);
                await repos.notificationRepository.createMany([notificationFor(foreign, OTHER_USER_ID)]);
                const page = await repos.notificationRepository.search({ userId: DEMO_USER_ID, ...PAGE });
                assert.deepEqual(
                    page.items.map((notification) => notification.id),
                    [created[0].id, created[3].id, created[2].id, created[1].id],
                );
                assert.equal(page.total, 4);
            }));

        void test("R2: search pagina y total refleja todas las coincidencias", () =>
            withBackend(async (repos) => {
                const ids: string[] = [];
                for (let index = 0; index < 5; index += 1) {
                    const notification = notificationFor(await seedEntry(repos, { at: minutes(index) }), DEMO_USER_ID);
                    await repos.notificationRepository.createMany([notification]);
                    ids.unshift(notification.id);
                }
                const first = await repos.notificationRepository.search({ userId: DEMO_USER_ID, page: 1, limit: 2 });
                const last = await repos.notificationRepository.search({ userId: DEMO_USER_ID, page: 3, limit: 2 });
                const beyond = await repos.notificationRepository.search({ userId: DEMO_USER_ID, page: 4, limit: 2 });
                assert.deepEqual(
                    first.items.map((notification) => notification.id),
                    ids.slice(0, 2),
                );
                assert.deepEqual(
                    last.items.map((notification) => notification.id),
                    ids.slice(4),
                );
                assert.equal(first.total, 5);
                assert.equal(last.total, 5);
                assert.deepEqual([beyond.items.length, beyond.total], [0, 5]);
                assert.deepEqual(await repos.notificationRepository.search({ userId: OTHER_USER_ID, ...PAGE }), {
                    items: [],
                    total: 0,
                });
            }));

        void test("R2: los filtros read y type se combinan", () =>
            withBackend(async (repos) => {
                const created = await seedEntry(repos, { at: minutes(0) });
                const notified = await seedEntry(repos, { at: minutes(1) });
                const unreadCreated = notificationFor(created, DEMO_USER_ID);
                const unreadNotified = notificationFor(notified, DEMO_USER_ID, {
                    type: NotificationType.SETTLEMENT_NOTIFIED,
                });
                await repos.notificationRepository.createMany([unreadCreated, unreadNotified]);
                await repos.notificationRepository.markRead(unreadCreated.id, DEMO_USER_ID, new Date());
                const ids = async (filter: { read?: boolean; type?: NotificationType }) =>
                    (await repos.notificationRepository.search({ userId: DEMO_USER_ID, ...PAGE, ...filter })).items.map(
                        (notification) => notification.id,
                    );
                assert.deepEqual(await ids({ read: true }), [unreadCreated.id]);
                assert.deepEqual(await ids({ read: false }), [unreadNotified.id]);
                assert.deepEqual(await ids({ type: NotificationType.SETTLEMENT_NOTIFIED }), [unreadNotified.id]);
                assert.deepEqual(await ids({ read: true, type: NotificationType.SETTLEMENT_NOTIFIED }), []);
                assert.deepEqual(await ids({ read: false, type: NotificationType.SETTLEMENT_NOTIFIED }), [
                    unreadNotified.id,
                ]);
            }));

        void test("R2: countUnread cuenta solo las no leidas del usuario", () =>
            withBackend(async (repos) => {
                const seed = await seedEntry(repos);
                const second = await seedEntry(repos, { at: minutes(1) });
                const mine = [notificationFor(seed, DEMO_USER_ID), notificationFor(second, DEMO_USER_ID)];
                await repos.notificationRepository.createMany([...mine, notificationFor(seed, OTHER_USER_ID)]);
                assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 2);
                await repos.notificationRepository.markRead(mine[0].id, DEMO_USER_ID, new Date());
                assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 1);
                assert.equal(await repos.notificationRepository.countUnread(OTHER_USER_ID), 1);
                assert.equal(await repos.notificationRepository.countUnread(randomUUID()), 0);
            }));

        void test("R2: findOwned y markRead devuelven null para ajena, inexistente o id mal formado", () =>
            withBackend(async (repos) => {
                const seed = await seedEntry(repos);
                const mine = notificationFor(seed, DEMO_USER_ID);
                await repos.notificationRepository.createMany([mine]);
                assert.deepEqual(
                    (await repos.notificationRepository.findOwned(mine.id, DEMO_USER_ID))?.toProps(),
                    mine.toProps(),
                );
                for (const id of [mine.id, randomUUID(), "no-es-uuid", ""]) {
                    const owner = id === mine.id ? OTHER_USER_ID : DEMO_USER_ID;
                    assert.equal(await repos.notificationRepository.findOwned(id, owner), null, id);
                    assert.equal(await repos.notificationRepository.markRead(id, owner, new Date()), null, id);
                }
                assert.equal((await repos.notificationRepository.findOwned(mine.id, DEMO_USER_ID))?.readAt, null);
            }));

        void test("R2: markRead es idempotente y conserva el primer readAt", () =>
            withBackend(async (repos) => {
                const seed = await seedEntry(repos);
                const mine = notificationFor(seed, DEMO_USER_ID);
                await repos.notificationRepository.createMany([mine]);
                const firstAt = new Date(Date.now() - 60_000);
                const first = await repos.notificationRepository.markRead(mine.id, DEMO_USER_ID, firstAt);
                const again = await repos.notificationRepository.markRead(mine.id, DEMO_USER_ID, new Date());
                assert.equal(first?.readAt?.getTime(), firstAt.getTime());
                assert.equal(again?.readAt?.getTime(), firstAt.getTime());
                assert.equal(
                    (await repos.notificationRepository.findOwned(mine.id, DEMO_USER_ID))?.readAt?.getTime(),
                    firstAt.getTime(),
                );
            }));

        void test("R2: markAllRead marca solo las no leidas del usuario y devuelve cuantas", () =>
            withBackend(async (repos) => {
                const one = await seedEntry(repos, { at: minutes(0) });
                const two = await seedEntry(repos, { at: minutes(1) });
                const three = await seedEntry(repos, { at: minutes(2) });
                const mine = [one, two, three].map((seed) => notificationFor(seed, DEMO_USER_ID));
                await repos.notificationRepository.createMany([...mine, notificationFor(one, OTHER_USER_ID)]);
                const firstAt = new Date(Date.now() - 120_000);
                await repos.notificationRepository.markRead(mine[0].id, DEMO_USER_ID, firstAt);
                assert.equal(await repos.notificationRepository.markAllRead(DEMO_USER_ID, new Date()), 2);
                assert.equal(await repos.notificationRepository.markAllRead(DEMO_USER_ID, new Date()), 0);
                assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 0);
                assert.equal(await repos.notificationRepository.countUnread(OTHER_USER_ID), 1);
                assert.equal(
                    (await repos.notificationRepository.findOwned(mine[0].id, DEMO_USER_ID))?.readAt?.getTime(),
                    firstAt.getTime(),
                );
            }));

        void test("R2: findUnnotifiedEntryIds respeta after, before, limit y orden, y excluye entradas con notificacion", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                const seeds: Awaited<ReturnType<typeof seedEntry>>[] = [];
                for (const offset of [30, 0, 10, 20, 40]) {
                    seeds.push(await seedEntry(repos, { settlementId: settlement.id, at: minutes(offset) }));
                }
                const [at30, at0, at10, at20, at40] = seeds;
                const find = (after: number, before: number, limit = 10) =>
                    repos.notificationRepository.findUnnotifiedEntryIds({
                        after: minutes(after),
                        before: minutes(before),
                        limit,
                    });
                assert.deepEqual(
                    await find(0, 50),
                    [at0, at10, at20, at30, at40].map((seed) => seed.entryId),
                );
                assert.deepEqual(
                    await find(10, 40),
                    [at10, at20, at30].map((seed) => seed.entryId),
                );
                assert.deepEqual(
                    await find(10, 41),
                    [at10, at20, at30, at40].map((seed) => seed.entryId),
                );
                assert.deepEqual(
                    await find(0, 50, 2),
                    [at0, at10].map((seed) => seed.entryId),
                );
                assert.deepEqual(await find(41, 50), []);
                await repos.notificationRepository.createMany([notificationFor(at10, DEMO_USER_ID)]);
                assert.deepEqual(
                    await find(0, 50),
                    [at0, at20, at30, at40].map((seed) => seed.entryId),
                );
            }));

        void test("N87: una entrada cuyo único destinatario eliminó su cuenta deja de estar pendiente", () =>
            withBackend(async (repos) => {
                await seedEntry(repos);
                const pending = () =>
                    repos.notificationRepository.findUnnotifiedEntryIds({
                        after: minutes(-5),
                        before: minutes(5),
                        limit: 10,
                    });
                const [entryId] = await pending();
                const entry = await repos.settlementHistoryRepository.findById(entryId);
                const recipientId = entry?.actorUserId === DEMO_USER_ID ? OTHER_USER_ID : DEMO_USER_ID;
                const recipient = await repos.userRepository.findById(recipientId);
                assert.ok(recipient);
                await repos.userRepository.save(recipient.anonymize(new Date(), "sin-acceso"));
                assert.deepEqual(await pending(), []);
            }));

        void test("R2: una entrada con la notificacion de un solo destinatario ya cuenta como notificada", () =>
            withBackend(async (repos) => {
                const seed = await seedEntry(repos);
                await repos.notificationRepository.createMany([notificationFor(seed, OTHER_USER_ID)]);
                assert.deepEqual(
                    await repos.notificationRepository.findUnnotifiedEntryIds({
                        after: minutes(-5),
                        before: minutes(5),
                        limit: 10,
                    }),
                    [],
                );
            }));

        void test("R7: un aviso de corte es idempotente por (cuenta, fecha, usuario) y conserva sus campos", () =>
            withBackend(async (repos) => {
                const accountId = randomUUID();
                const first = cutOffReminderFor(accountId, DEMO_USER_ID, "2026-12-15");
                assert.equal(await repos.notificationRepository.createMany([first]), 1);
                assert.equal(
                    await repos.notificationRepository.createMany([
                        cutOffReminderFor(accountId, DEMO_USER_ID, "2026-12-15"),
                    ]),
                    0,
                );
                assert.equal(
                    await repos.notificationRepository.createMany([
                        cutOffReminderFor(accountId, DEMO_USER_ID, "2027-01-15"),
                        cutOffReminderFor(accountId, OTHER_USER_ID, "2026-12-15"),
                        cutOffReminderFor(randomUUID(), DEMO_USER_ID, "2026-12-15"),
                    ]),
                    3,
                );
                const found = await repos.notificationRepository.findOwned(first.id, DEMO_USER_ID);
                assert.deepEqual(found?.toProps(), first.toProps());
                assert.equal(found.cutOffDate, "2026-12-15");
                assert.equal(found.historyEntryId, null);
            }));

        void test("R10: createMany mezcla liquidacion y corte, y la bandeja filtra por tipo", () =>
            withBackend(async (repos) => {
                const seed = await seedEntry(repos);
                const settlement = notificationFor(seed, DEMO_USER_ID);
                const reminder = cutOffReminderFor(randomUUID(), DEMO_USER_ID, "2026-12-15", minutes(5));
                assert.equal(await repos.notificationRepository.createMany([settlement, reminder]), 2);
                assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 2);
                const all = await repos.notificationRepository.search({ userId: DEMO_USER_ID, ...PAGE });
                assert.deepEqual(
                    all.items.map((notification) => notification.id),
                    [reminder.id, settlement.id],
                );
                const onlyReminders = await repos.notificationRepository.search({
                    userId: DEMO_USER_ID,
                    type: NotificationType.CARD_CUTOFF_REMINDER,
                    ...PAGE,
                });
                assert.deepEqual(
                    onlyReminders.items.map((notification) => notification.id),
                    [reminder.id],
                );
                assert.deepEqual(
                    await repos.notificationRepository.findUnnotifiedEntryIds({
                        after: minutes(-5),
                        before: minutes(5),
                        limit: 10,
                    }),
                    [],
                );
            }));

        void test("R10: markRead y markAllRead alcanzan los avisos de corte", () =>
            withBackend(async (repos) => {
                const reminder = cutOffReminderFor(randomUUID(), DEMO_USER_ID, "2026-12-15");
                const other = cutOffReminderFor(randomUUID(), DEMO_USER_ID, "2026-12-16");
                await repos.notificationRepository.createMany([reminder, other]);
                const at = new Date(Date.now() + 60_000);
                assert.equal(
                    (await repos.notificationRepository.markRead(reminder.id, DEMO_USER_ID, at))?.readAt?.getTime(),
                    at.getTime(),
                );
                assert.equal(await repos.notificationRepository.markAllRead(DEMO_USER_ID, at), 1);
                assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 0);
            }));

        void test("N65 R14, R19: un recordatorio es único por usuario, tipo, pago y fecha, y conserva su origen", () =>
            withBackend(async (repos) => {
                const inbox = repos.notificationRepository;
                const sourceId = randomUUID();
                const accountId = randomUUID();
                const reminder = (userId: string, dueDate = "2026-12-18") =>
                    Notification.createPaymentReminder({
                        id: randomUUID(),
                        userId,
                        type: NotificationType.RECURRING_PAYMENT_REMINDER,
                        recurringPaymentId: sourceId,
                        accountId,
                        dueDate,
                        amountInCents: 900,
                        message: "Tu pago recurrente toca pronto.",
                        createdAt: minutes(0),
                    });
                assert.equal(await inbox.createMany([reminder(DEMO_USER_ID)]), 1);
                assert.equal(await inbox.createMany([reminder(DEMO_USER_ID)]), 0);
                assert.equal(
                    await inbox.createMany([reminder(OTHER_USER_ID), reminder(DEMO_USER_ID, "2027-01-18")]),
                    2,
                );
                assert.equal(await inbox.createMany([cutOffReminderFor(accountId, DEMO_USER_ID, "2026-12-18")]), 1);
                const card = Notification.createPaymentReminder({
                    id: randomUUID(),
                    userId: DEMO_USER_ID,
                    type: NotificationType.CARD_PAYMENT_REMINDER,
                    accountId,
                    dueDate: "2026-12-18",
                    amountInCents: 900,
                    message: "Fecha límite.",
                    createdAt: minutes(0),
                });
                const personal = Notification.createPaymentReminder({
                    id: randomUUID(),
                    userId: DEMO_USER_ID,
                    type: NotificationType.DEBT_COLLECTION_REMINDER,
                    personalDebtId: randomUUID(),
                    dueDate: "2026-12-18",
                    amountInCents: 900,
                    message: "Por cobrar.",
                    createdAt: minutes(0),
                });
                assert.equal(await inbox.createMany([card, personal]), 2);
                const stored = await inbox.findOwned(personal.id, DEMO_USER_ID);
                assert.deepEqual(stored?.toProps(), personal.toProps());
                const found = await inbox.search({
                    userId: DEMO_USER_ID,
                    type: NotificationType.RECURRING_PAYMENT_REMINDER,
                    page: 1,
                    limit: 10,
                });
                assert.equal(found.total, 2);
                assert.equal(found.items[0].recurringPaymentId, sourceId);
            }));

        void test("N104 R21, R23, R25: el aviso de novedad es único, no tiene monto y se oculta al retirarla", () =>
            withBackend(async ({ notificationRepository: inbox, releaseNoteRepository: notes }) => {
                const note = publishedNote(minutes(0).toISOString());
                await notes.create(note);
                const notice = (userId: string) =>
                    Notification.createForReleaseNote({
                        id: randomUUID(),
                        userId,
                        releaseNoteId: note.id,
                        publishedAt: minutes(0),
                    });
                const mine = notice(DEMO_USER_ID);
                assert.equal(await inbox.createMany([mine]), 1);
                assert.equal(await inbox.createMany([notice(DEMO_USER_ID)]), 0);
                assert.equal(await inbox.createMany([notice(OTHER_USER_ID)]), 1);
                assert.deepEqual((await inbox.findOwned(mine.id, DEMO_USER_ID))?.toProps(), mine.toProps());

                const withdrawn = note.apply({ status: ReleaseNoteStatus.DRAFT }, minutes(1));
                await notes.save(withdrawn);
                assert.equal((await inbox.search({ userId: DEMO_USER_ID, ...PAGE })).total, 0);
                assert.equal(await inbox.countUnread(DEMO_USER_ID), 0);
                assert.equal(await inbox.findOwned(mine.id, DEMO_USER_ID), null);
                assert.equal(await inbox.markRead(mine.id, DEMO_USER_ID, minutes(2)), null);
                assert.equal(await inbox.markAllRead(DEMO_USER_ID, minutes(2)), 0);

                await notes.save(withdrawn.apply({ status: ReleaseNoteStatus.PUBLISHED }, minutes(3)));
                assert.equal(await inbox.countUnread(DEMO_USER_ID), 1);
                assert.equal((await inbox.markRead(mine.id, DEMO_USER_ID, minutes(4)))?.isRead(), true);
                assert.equal(await inbox.markAllRead(OTHER_USER_ID, minutes(4)), 1);

                await inbox.deleteByReleaseNote(note.id);
                assert.equal((await inbox.search({ userId: DEMO_USER_ID, ...PAGE })).total, 0);
                assert.equal((await inbox.search({ userId: OTHER_USER_ID, ...PAGE })).total, 0);
            }));

        void test("R2: las notificaciones creadas en una transaccion que falla se revierten y las confirmadas se conservan", () =>
            withBackend(async (repos) => {
                const kept = await seedEntry(repos, { at: minutes(0) });
                const lost = await seedEntry(repos, { at: minutes(1) });
                await repos.unitOfWork.run(() =>
                    repos.notificationRepository.createMany([notificationFor(kept, DEMO_USER_ID)]),
                );
                await assert.rejects(
                    repos.unitOfWork.run(async () => {
                        await repos.notificationRepository.createMany([notificationFor(lost, DEMO_USER_ID)]);
                        throw new Error("fallo tras crear");
                    }),
                    /fallo tras crear/,
                );
                const page = await repos.notificationRepository.search({ userId: DEMO_USER_ID, ...PAGE });
                assert.deepEqual(
                    page.items.map((notification) => notification.historyEntryId),
                    [kept.entryId],
                );
            }));
    });
}
