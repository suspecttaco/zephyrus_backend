import { test } from "node:test";
import assert from "node:assert/strict";
import {
    NOTIFICATION_JOB,
    QueueNotificationObserver,
    notificationJobId,
} from "../src/application/settlement-observers/queue-notification-observer.js";
import type { SettlementChangedEvent } from "../src/application/settlement-events.js";
import {
    QueueUnavailableError,
    type EnqueueOptions,
    type EnqueueReceipt,
    type JobData,
    type JobQueue,
} from "../src/application/job-queue.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { InMemoryJobQueue } from "../src/infrastructure/queue/memory-job-queue.js";

const event: SettlementChangedEvent = {
    historyEntryId: "7b0f2b86-8d36-4a4e-9b0d-7e2f2a7a0001",
    settlementId: "s1",
    groupId: "g1",
    fromStatus: null,
    toStatus: SettlementStatus.CALCULATED_PENDING,
};

const policy = { maxAttempts: 3, baseMs: 10, maxMs: 100 };

class ScriptedQueue extends InMemoryJobQueue {
    calls: { name: string; data: JobData; options: EnqueueOptions | undefined }[] = [];
    constructor(private readonly behavior: () => Promise<EnqueueReceipt>) {
        super({ policy, maxPayloadBytes: 65_536 });
    }
    override enqueue(name: string, data: JobData, options?: EnqueueOptions): Promise<EnqueueReceipt> {
        this.calls.push({ name, data, options });
        return this.behavior();
    }
}

const asQueue = (queue: ScriptedQueue): JobQueue => queue;

void test("R6: el observador encola notification.settlement con jobId notif-<entrada> y solo el id en los datos", async () => {
    const queue = new InMemoryJobQueue({ policy, maxPayloadBytes: 65_536 });
    new QueueNotificationObserver(queue, 500, () => undefined).onSettlementChanged(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(NOTIFICATION_JOB, "notification.settlement");
    assert.equal(notificationJobId(event.historyEntryId), `notif-${event.historyEntryId}`);
    assert.equal((await queue.stats()).waiting, 1);
    const job = queue.state.waiting[0];
    assert.equal(job.id, `notif-${event.historyEntryId}`);
    assert.equal(job.name, NOTIFICATION_JOB);
    assert.deepEqual(job.data, { historyEntryId: event.historyEntryId });
});

void test("R6: el mismo evento dos veces deduplica por jobId", async () => {
    const queue = new InMemoryJobQueue({ policy, maxPayloadBytes: 65_536 });
    const observer = new QueueNotificationObserver(queue, 500, () => undefined);
    observer.onSettlementChanged(event);
    observer.onSettlementChanged(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal((await queue.stats()).waiting, 1);
});

void test("R6: onSettlementChanged devuelve sin esperar al encolado (cola que nunca resuelve)", () => {
    const queue = new ScriptedQueue(() => new Promise<EnqueueReceipt>(() => undefined));
    new QueueNotificationObserver(asQueue(queue), 5000, () => undefined).onSettlementChanged(event);
    assert.equal(queue.calls.length, 1);
});

void test("R6: una cola que lanza se registra sin los datos del trabajo y no lanza", async () => {
    const queue = new ScriptedQueue(() => Promise.reject(new QueueUnavailableError()));
    const logged: [string, unknown][] = [];
    new QueueNotificationObserver(asQueue(queue), 500, (name, error) => logged.push([name, error])).onSettlementChanged(
        event,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    assert.equal(logged.length, 1);
    assert.equal(logged[0][0], NOTIFICATION_JOB);
    assert.ok(logged[0][1] instanceof QueueUnavailableError);
    assert.ok(!JSON.stringify(logged).includes(event.historyEntryId));
});

void test("R6: una cola colgada expira a timeoutMs y queda registrada", async () => {
    const queue = new ScriptedQueue(() => new Promise<EnqueueReceipt>(() => undefined));
    const logged: string[] = [];
    new QueueNotificationObserver(asQueue(queue), 50, (name, error) => {
        logged.push(`${name}:${error instanceof Error ? error.message : ""}`);
    }).onSettlementChanged(event);
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(logged, [`${NOTIFICATION_JOB}:enqueue timed out`]);
});
