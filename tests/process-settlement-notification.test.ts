import { User } from "../src/domain/entities/user.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { ack, nack, type JobContext } from "../src/application/job-queue.js";
import { registerJobHandlers } from "../src/application/register-job-handlers.js";
import { noCharge } from "./support/no-charge.js";
import {
    NOTIFICATION_JOB,
    notificationJobId,
} from "../src/application/settlement-observers/queue-notification-observer.js";
import { CreateSettlement } from "../src/application/use-cases/settlements/create-settlement.js";
import { SettleDebt } from "../src/application/use-cases/settlements/settle-debt.js";
import { createSettlementNotificationHandler } from "../src/application/use-cases/notifications/process-settlement-notification.js";
import type { Notification } from "../src/domain/entities/notification.js";
import { SettlementTransition } from "../src/domain/entities/settlement-transition.js";
import { NotificationType, SettlementStatus } from "../src/domain/enums.js";
import type { INotificationRepository } from "../src/domain/repositories/notification-repository.js";
import { buildJobContext } from "../src/infrastructure/queue/job-context.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { FakeClock } from "./support/fake-clock.js";
import { settlementHousehold } from "./support/settlement-household.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED } = SettlementStatus;

const job = (data: Record<string, unknown>): JobContext =>
    buildJobContext({
        id: "j1",
        name: NOTIFICATION_JOB,
        data: data as never,
        attempt: 1,
        maxAttempts: 5,
        enqueuedAt: new Date(),
    });

async function setup() {
    const house = await settlementHousehold();
    const { repos } = house;
    const handler = createSettlementNotificationHandler({
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
    });
    const entryOf = async (settlementId: string): Promise<SettlementTransition> => {
        const entries = await repos.settlementHistoryRepository.findBySettlement(settlementId);
        return entries[entries.length - 1];
    };
    const inbox = async (userId: string) =>
        (await repos.notificationRepository.search({ userId, page: 1, limit: 100 })).items;
    return { house, repos, handler, entryOf, inbox };
}

void test("R7: el actor acreedor notifica al deudor con el tipo, el monto y la fecha de la entrada", async () => {
    const { house, handler, entryOf, inbox } = await setup();
    const settlement = await house.seed(CALCULATED_PENDING, 1250);
    await house.transition.execute({
        context: house.people.creditor.context,
        settlementId: settlement.id,
        target: NOTIFIED,
    });
    const entry = await entryOf(settlement.id);
    assert.deepEqual(await handler(job({ historyEntryId: entry.id })), ack());
    const [forDebtor] = await inbox(house.people.debtor.id);
    assert.equal(forDebtor.type, NotificationType.SETTLEMENT_NOTIFIED);
    assert.equal(forDebtor.message, "Tienes una liquidación por $12.50 pendiente de pago.");
    assert.equal(forDebtor.amountInCents, 1250);
    assert.equal(forDebtor.actorUserId, house.people.creditor.id);
    assert.equal(forDebtor.settlementId, settlement.id);
    assert.equal(forDebtor.groupId, house.group.id);
    assert.equal(forDebtor.historyEntryId, entry.id);
    assert.equal(forDebtor.createdAt.getTime(), entry.createdAt.getTime());
    assert.equal(forDebtor.readAt, null);
    assert.deepEqual(await inbox(house.people.creditor.id), []);
});

void test("R7: el actor deudor notifica al acreedor y un administrador ajeno notifica a ambas partes", async () => {
    const { house, handler, entryOf, inbox } = await setup();
    const declared = await house.seed(NOTIFIED);
    await house.transition.execute({
        context: house.people.debtor.context,
        settlementId: declared.id,
        target: PAID_UNDER_REVIEW,
    });
    await handler(job({ historyEntryId: (await entryOf(declared.id)).id }));
    assert.deepEqual(
        (await inbox(house.people.creditor.id)).map((item) => item.type),
        [NotificationType.SETTLEMENT_PAYMENT_DECLARED],
    );
    assert.deepEqual(await inbox(house.people.debtor.id), []);

    const byAdmin = await house.seed(CALCULATED_PENDING);
    await house.transition.execute({
        context: house.people.admin.context,
        settlementId: byAdmin.id,
        target: NOTIFIED,
    });
    await handler(job({ historyEntryId: (await entryOf(byAdmin.id)).id }));
    assert.equal((await inbox(house.people.debtor.id)).length, 1);
    assert.equal((await inbox(house.people.creditor.id)).length, 2);
    assert.deepEqual(await inbox(house.people.admin.id), []);
});

void test("R7: repetir el trabajo tres veces o cinco a la vez deja una notificacion por entrada y destinatario", async () => {
    const { house, handler, entryOf, inbox } = await setup();
    const settlement = await house.seed(CALCULATED_PENDING);
    await house.transition.execute({
        context: house.people.admin.context,
        settlementId: settlement.id,
        target: NOTIFIED,
    });
    const data = { historyEntryId: (await entryOf(settlement.id)).id };
    for (let run = 0; run < 3; run += 1) assert.deepEqual(await handler(job(data)), ack());
    assert.equal((await inbox(house.people.debtor.id)).length, 1);
    assert.equal((await inbox(house.people.creditor.id)).length, 1);
    const concurrent = await house.seed(CALCULATED_PENDING);
    await house.transition.execute({
        context: house.people.admin.context,
        settlementId: concurrent.id,
        target: NOTIFIED,
    });
    const other = { historyEntryId: (await entryOf(concurrent.id)).id };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => handler(job(other))));
    assert.deepEqual(results, [ack(), ack(), ack(), ack(), ack()]);
    assert.equal((await inbox(house.people.debtor.id)).length, 2);
    assert.equal((await inbox(house.people.creditor.id)).length, 2);
});

void test("R7: la creacion y saldar tambien notifican a la contraparte", async () => {
    const { house, repos, handler, entryOf, inbox } = await setup();
    const { people, group } = house;
    const created = await new CreateSettlement(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        repos.unitOfWork,
        new CrossBalanceLedger(repos.crossBalanceRepository),
    ).execute({
        context: people.admin.context,
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 700,
    });
    await handler(job({ historyEntryId: (await entryOf(created.id)).id }));
    assert.deepEqual(
        (await inbox(people.debtor.id)).map((item) => [item.type, item.message]),
        [[NotificationType.SETTLEMENT_CREATED, "Se creó una liquidación por $7.00."]],
    );
    await house.owe(100);
    const { settlement } = await new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    ).execute({
        context: people.debtor.context,
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 40,
    });
    await handler(job({ historyEntryId: (await entryOf(settlement.id)).id }));
    assert.deepEqual(
        (await inbox(people.creditor.id)).map((item) => item.type),
        [NotificationType.SETTLEMENT_VERIFIED, NotificationType.SETTLEMENT_CREATED],
    );
    assert.equal((await inbox(people.debtor.id)).length, 1);
});

void test("R7: una liquidacion borrada despues igual notifica (includeDeleted)", async () => {
    const { house, repos, handler, entryOf, inbox } = await setup();
    const settlement = await house.seed(CALCULATED_PENDING);
    await house.transition.execute({
        context: house.people.creditor.context,
        settlementId: settlement.id,
        target: NOTIFIED,
    });
    assert.equal(await repos.settlementRepository.softDelete(settlement.id, new Date()), true);
    assert.deepEqual(await handler(job({ historyEntryId: (await entryOf(settlement.id)).id })), ack());
    assert.equal((await inbox(house.people.debtor.id)).length, 1);
});

void test("R7: payload invalido, entrada o liquidacion inexistente y par sin tipo se rechazan sin reintento", async () => {
    const { house, repos, handler, inbox } = await setup();
    const noRetry = (reason: string) => nack(reason, { retry: false });
    assert.deepEqual(await handler(job({})), noRetry("invalid payload"));
    assert.deepEqual(await handler(job({ historyEntryId: 5 })), noRetry("invalid payload"));
    assert.deepEqual(await handler(job({ historyEntryId: "no-es-uuid" })), noRetry("invalid payload"));
    assert.deepEqual(await handler(job({ historyEntryId: randomUUID() })), noRetry("history entry not found"));

    const orphan = SettlementTransition.create({
        id: randomUUID(),
        settlementId: randomUUID(),
        fromStatus: null,
        toStatus: CALCULATED_PENDING,
        actorUserId: house.people.admin.id,
    });
    await repos.settlementHistoryRepository.append(orphan);
    assert.deepEqual(await handler(job({ historyEntryId: orphan.id })), noRetry("settlement not found"));

    const settlement = await house.seed(CALCULATED_PENDING);
    const impossible = SettlementTransition.create({
        id: randomUUID(),
        settlementId: settlement.id,
        fromStatus: NOTIFIED,
        toStatus: VERIFIED_SETTLED,
        actorUserId: house.people.creditor.id,
    });
    await repos.settlementHistoryRepository.append(impossible);
    assert.deepEqual(await handler(job({ historyEntryId: impossible.id })), noRetry("entry has no notification"));
    assert.deepEqual(await inbox(house.people.debtor.id), []);
    assert.deepEqual(await inbox(house.people.creditor.id), []);
});

function flaky(inner: INotificationRepository, failures: { remaining: number }): INotificationRepository {
    return {
        ...inner,
        createMany: (items: Notification[]) => {
            if (failures.remaining > 0) {
                failures.remaining -= 1;
                return Promise.reject(new Error("fallo transitorio de persistencia"));
            }
            return inner.createMany(items);
        },
    };
}

async function runWithQueue(failures: number, maxAttempts: number) {
    const { house, repos, entryOf, inbox } = await setup();
    const settlement = await house.seed(CALCULATED_PENDING);
    await house.transition.execute({
        context: house.people.creditor.context,
        settlementId: settlement.id,
        target: NOTIFIED,
    });
    const entry = await entryOf(settlement.id);
    const clock = new FakeClock();
    const queue = new InMemoryJobQueue({
        policy: { maxAttempts, baseMs: 10, maxMs: 100 },
        maxPayloadBytes: 65_536,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
    });
    const worker = new InMemoryJobWorker(queue, { concurrency: 1, shutdownTimeoutMs: 1000 });
    registerJobHandlers(worker, {
        zones: fixedTimeZoneResolver(),
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: flaky(repos.notificationRepository, { remaining: failures }),
        users: repos.userRepository,
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        charge: noCharge,
    });
    await worker.start();
    await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: entry.id }, { jobId: notificationJobId(entry.id) });
    for (let step = 0; step < maxAttempts + 1; step += 1) {
        await worker.drain();
        await new Promise((resolve) => setImmediate(resolve));
        clock.advanceToNext();
    }
    await worker.drain();
    await worker.stop();
    return { queue, inbox: await inbox(house.people.debtor.id) };
}

void test("R7: un fallo transitorio del repositorio se reintenta con el worker y termina en ack con una sola notificacion", async () => {
    const { queue, inbox } = await runWithQueue(2, 5);
    assert.equal(inbox.length, 1);
    assert.equal((await queue.stats()).deadLettered, 0);
    await queue.close();
});

void test("R7: si el fallo persiste hasta agotar los intentos el trabajo pasa a la DLQ y no hay notificacion", async () => {
    const { queue, inbox } = await runWithQueue(10, 3);
    assert.equal(inbox.length, 0);
    const [dead] = await queue.deadLetters();
    assert.equal(dead.name, NOTIFICATION_JOB);
    assert.match(dead.reason, /fallo transitorio/);
    await queue.close();
});

void test("N87 R21: una cuenta eliminada no recibe notificaciones de liquidación", async () => {
    const { house, repos, handler, entryOf, inbox } = await setup();
    const { debtor, creditor } = house.people;
    const gone = User.create({ id: debtor.id, email: "gone@example.test", passwordHash: "x", name: "Ida" });
    await repos.userRepository.save(gone.anonymize(new Date(), "!deleted"));
    const settlement = await house.seed(CALCULATED_PENDING, 1250);
    await house.transition.execute({ context: creditor.context, settlementId: settlement.id, target: NOTIFIED });
    const entry = await entryOf(settlement.id);
    assert.deepEqual(await handler(job({ historyEntryId: entry.id })), ack());
    assert.deepEqual(await inbox(debtor.id), []);
});
