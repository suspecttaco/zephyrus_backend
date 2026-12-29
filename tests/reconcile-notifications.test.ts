import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    QueueUnavailableError,
    nack,
    type EnqueueOptions,
    type EnqueueReceipt,
    type JobData,
} from "../src/application/job-queue.js";
import { registerJobHandlers } from "../src/application/register-job-handlers.js";
import { noCharge } from "./support/no-charge.js";
import { SettlementEventPublisher } from "../src/application/settlement-events.js";
import {
    NOTIFICATION_JOB,
    QueueNotificationObserver,
    notificationJobId,
} from "../src/application/settlement-observers/queue-notification-observer.js";
import { ReconcileNotifications } from "../src/application/use-cases/notifications/reconcile-notifications.js";
import { SettlementTransition } from "../src/domain/entities/settlement-transition.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { settlementHousehold } from "./support/settlement-household.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const SETTINGS = { reconcileGraceSeconds: 30, reconcileWindowHours: 24, reconcileBatch: 200, enqueueTimeoutMs: 100 };
const policy = { maxAttempts: 3, baseMs: 10, maxMs: 100 };

class ScriptedQueue extends InMemoryJobQueue {
    attempts = 0;
    constructor(private readonly failOn: (attempt: number) => boolean) {
        super({ policy, maxPayloadBytes: 65_536 });
    }
    override enqueue(name: string, data: JobData, options?: EnqueueOptions): Promise<EnqueueReceipt> {
        this.attempts += 1;
        if (this.failOn(this.attempts)) return Promise.reject(new QueueUnavailableError());
        return super.enqueue(name, data, options);
    }
}

async function setup(queue: InMemoryJobQueue = new InMemoryJobQueue({ policy, maxPayloadBytes: 65_536 })) {
    const house = await settlementHousehold();
    const { repos } = house;
    const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
    registerJobHandlers(worker, {
        zones: fixedTimeZoneResolver(),
        history: repos.settlementHistoryRepository,
        settlements: repos.settlementRepository,
        notifications: repos.notificationRepository,
        users: repos.userRepository,
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        charge: noCharge,
    });
    const publisher = new SettlementEventPublisher();
    publisher.subscribe(new QueueNotificationObserver(queue, 100, () => undefined));
    const reconcile = (settings = SETTINGS) =>
        new ReconcileNotifications(repos.notificationRepository, queue, settings);
    const later = () => new Date(Date.now() + 60_000);
    const notify = async () => {
        const settlement = await house.seed(SettlementStatus.CALCULATED_PENDING);
        await house.transitioner({ events: publisher }).execute({
            context: house.people.creditor.context,
            settlementId: settlement.id,
            target: SettlementStatus.NOTIFIED,
        });
        return settlement;
    };
    const debtorInbox = async () =>
        (await repos.notificationRepository.search({ userId: house.people.debtor.id, page: 1, limit: 50 })).items;
    return { house, repos, worker, queue, reconcile, later, notify, debtorInbox };
}

void test("R9: si el primer encolado falla, la notificacion aparece tras el barrido", async () => {
    const queue = new ScriptedQueue((attempt) => attempt === 1);
    const { worker, reconcile, later, notify, debtorInbox } = await setup(queue);
    await worker.start();
    await notify();
    await worker.drain();
    assert.equal((await debtorInbox()).length, 0);
    assert.deepEqual(await reconcile().execute({ now: later() }), { found: 1, enqueued: 1, duplicates: 0, failed: 0 });
    await worker.drain();
    assert.equal((await debtorInbox()).length, 1);
    await worker.stop();
});

void test("R9: sin pendientes el barrido no encola nada", async () => {
    const queue = new ScriptedQueue(() => false);
    const { worker, reconcile, later, notify, debtorInbox } = await setup(queue);
    await worker.start();
    await notify();
    await worker.drain();
    const attempts = queue.attempts;
    assert.equal((await debtorInbox()).length, 1);
    assert.deepEqual(await reconcile().execute({ now: later() }), { found: 0, enqueued: 0, duplicates: 0, failed: 0 });
    assert.equal(queue.attempts, attempts);
    await worker.stop();
});

async function seedEntries(
    house: Awaited<ReturnType<typeof setup>>["house"],
    now: Date,
    agesInSeconds: number[],
): Promise<string[]> {
    const ids: string[] = [];
    for (const age of agesInSeconds) {
        const entry = SettlementTransition.restore({
            id: randomUUID(),
            settlementId: randomUUID(),
            fromStatus: null,
            toStatus: SettlementStatus.CALCULATED_PENDING,
            actorUserId: house.people.admin.id,
            notes: null,
            createdAt: new Date(now.getTime() - age * 1000),
        });
        await house.repos.settlementHistoryRepository.append(entry);
        ids.push(entry.id);
    }
    return ids;
}

const queuedIds = (queue: InMemoryJobQueue): string[] => queue.state.waiting.map((job) => job.id).sort();

void test("R9: el barrido respeta la gracia, la ventana y el lote", async () => {
    const { house, queue, reconcile } = await setup();
    const now = new Date("2026-11-15T12:00:00.000Z");
    const [tooFresh, atGrace, recent, oldest, atWindow, beyondWindow] = await seedEntries(house, now, [
        29,
        30,
        3600,
        24 * 3600 - 1,
        24 * 3600,
        24 * 3600 + 1,
    ]);
    const report = await reconcile().execute({ now });
    assert.deepEqual(report, { found: 3, enqueued: 3, duplicates: 0, failed: 0 });
    assert.deepEqual(queuedIds(queue), [recent, oldest, atWindow].map(notificationJobId).sort());
    assert.ok(!queuedIds(queue).includes(notificationJobId(tooFresh)));
    assert.ok(!queuedIds(queue).includes(notificationJobId(atGrace)));
    assert.ok(!queuedIds(queue).includes(notificationJobId(beyondWindow)));

    const batched = await setup();
    await seedEntries(batched.house, now, [100, 200, 300, 400, 500]);
    const small = await batched.reconcile({ ...SETTINGS, reconcileBatch: 2 }).execute({ now });
    assert.deepEqual(small, { found: 2, enqueued: 2, duplicates: 0, failed: 0 });
});

void test("R9: el lote toma primero las entradas mas antiguas y las demas esperan al siguiente ciclo", async () => {
    const { house, queue, reconcile } = await setup();
    const now = new Date("2026-11-15T12:00:00.000Z");
    const [newest, middle, oldest] = await seedEntries(house, now, [100, 200, 300]);
    await reconcile({ ...SETTINGS, reconcileBatch: 2 }).execute({ now });
    assert.deepEqual(queuedIds(queue), [oldest, middle].map(notificationJobId).sort());
    assert.ok(!queuedIds(queue).includes(notificationJobId(newest)));
});

void test("R9: un trabajo ya en cola o en la DLQ cuenta como duplicado", async () => {
    const { house, queue, reconcile } = await setup();
    const now = new Date("2026-11-15T12:00:00.000Z");
    const ids = await seedEntries(house, now, [100, 200]);
    for (const id of ids)
        await queue.enqueue(NOTIFICATION_JOB, { historyEntryId: id }, { jobId: notificationJobId(id) });
    assert.deepEqual(await reconcile().execute({ now }), { found: 2, enqueued: 0, duplicates: 2, failed: 0 });

    const worker = new InMemoryJobWorker(queue, { concurrency: 1, shutdownTimeoutMs: 100 });
    worker.register(NOTIFICATION_JOB, () => Promise.resolve(nack("rechazado", { retry: false })));
    await worker.start();
    await worker.drain();
    await worker.stop();
    assert.equal((await queue.deadLetters()).length, 2);
    assert.deepEqual(await reconcile().execute({ now }), { found: 2, enqueued: 0, duplicates: 2, failed: 0 });
});

void test("R9: un fallo a mitad no detiene el resto y se cuenta en failed", async () => {
    const queue = new ScriptedQueue((attempt) => attempt === 2);
    const { house, reconcile } = await setup(queue);
    const now = new Date("2026-11-15T12:00:00.000Z");
    await seedEntries(house, now, [100, 200, 300]);
    assert.deepEqual(await reconcile().execute({ now }), { found: 3, enqueued: 2, duplicates: 0, failed: 1 });
    assert.equal(queue.state.waiting.length, 2);
});

void test("R9: con la cola caida el barrido no lanza y cuenta todos como failed", async () => {
    const queue = new ScriptedQueue(() => true);
    const { house, reconcile } = await setup(queue);
    const now = new Date("2026-11-15T12:00:00.000Z");
    await seedEntries(house, now, [100, 200]);
    assert.deepEqual(await reconcile().execute({ now }), { found: 2, enqueued: 0, duplicates: 0, failed: 2 });
});

void test("R9: una cola colgada acota cada intento a enqueueTimeoutMs", async () => {
    class Hanging extends InMemoryJobQueue {
        override enqueue(): Promise<EnqueueReceipt> {
            return new Promise<EnqueueReceipt>(() => undefined);
        }
    }
    const { house, reconcile } = await setup(new Hanging({ policy, maxPayloadBytes: 65_536 }));
    const now = new Date("2026-11-15T12:00:00.000Z");
    await seedEntries(house, now, [100]);
    const report = await reconcile({ ...SETTINGS, enqueueTimeoutMs: 50 }).execute({ now });
    assert.deepEqual(report, { found: 1, enqueued: 0, duplicates: 0, failed: 1 });
});

void test("R9: dos barridos concurrentes producen una sola notificacion por destinatario", async () => {
    const queue = new ScriptedQueue((attempt) => attempt === 1);
    const { worker, reconcile, later, notify, debtorInbox, house, repos } = await setup(queue);
    await worker.start();
    const settlement = await notify();
    await worker.drain();
    const now = later();
    const reports = await Promise.all([reconcile().execute({ now }), reconcile().execute({ now })]);
    await worker.drain();
    assert.equal(reports[0].enqueued + reports[1].enqueued, 1);
    assert.equal(reports[0].duplicates + reports[1].duplicates, 1);
    assert.equal((await debtorInbox()).length, 1);
    assert.equal(
        (await repos.notificationRepository.search({ userId: house.people.creditor.id, page: 1, limit: 10 })).total,
        0,
    );
    assert.ok(settlement.id);
    await worker.stop();
});
