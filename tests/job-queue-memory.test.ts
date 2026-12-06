import { test } from "node:test";
import assert from "node:assert/strict";
import { ack, nack, type JobContext } from "../src/application/job-queue.js";
import { retryDelayMs } from "../src/application/retry-policy.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { CONTRACT_POLICY, defineJobQueueContract, type JobQueueHarness } from "./contracts/job-queue-contract.js";
import { FakeClock } from "./support/fake-clock.js";

const MAX_PAYLOAD_BYTES = 65_536;

function createMemoryHarness(clock = new FakeClock()): JobQueueHarness & { clock: FakeClock } {
    const queue = new InMemoryJobQueue({
        policy: CONTRACT_POLICY,
        maxPayloadBytes: MAX_PAYLOAD_BYTES,
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
    });
    return {
        clock,
        queue,
        policy: CONTRACT_POLICY,
        exactTiming: true,
        now: clock.millis,
        createWorker: (options = {}) =>
            new InMemoryJobWorker(queue, {
                concurrency: options.concurrency ?? 5,
                shutdownTimeoutMs: options.shutdownTimeoutMs ?? 8000,
            }),
        async step() {
            await new Promise((resolve) => setImmediate(resolve));
            clock.advanceToNext();
        },
        dispose: () => queue.close(),
    };
}

defineJobQueueContract("memory", () => Promise.resolve(createMemoryHarness()));

void test("R2: drain espera a que no haya trabajo activo ni inmediato", async () => {
    const harness = createMemoryHarness();
    const worker = harness.createWorker({ concurrency: 1 }) as InMemoryJobWorker;
    const seen: string[] = [];
    worker.register("n", (job: JobContext) => {
        seen.push(job.id);
        return Promise.resolve(ack());
    });
    await worker.start();
    for (const id of ["a1", "a2", "a3"]) await harness.queue.enqueue("n", {}, { jobId: id });
    await worker.drain();
    assert.deepEqual(seen, ["a1", "a2", "a3"]);
    await worker.stop();
});

void test("R2: con el reloj falso la espera de reintento coincide con retryDelayMs en cada intento", async () => {
    const harness = createMemoryHarness();
    const worker = harness.createWorker({ concurrency: 1 }) as InMemoryJobWorker;
    const times: number[] = [];
    worker.register("n", () => {
        times.push(harness.clock.millis());
        return Promise.resolve(nack("x"));
    });
    await worker.start();
    await harness.queue.enqueue("n", {});
    for (let round = 0; round < 3; round++) {
        await worker.drain();
        harness.clock.advanceToNext();
    }
    await worker.drain();
    assert.equal(times.length, CONTRACT_POLICY.maxAttempts);
    assert.deepEqual(
        [times[1] - times[0], times[2] - times[1]],
        [retryDelayMs(1, CONTRACT_POLICY), retryDelayMs(2, CONTRACT_POLICY)],
    );
    assert.equal((await harness.queue.stats()).deadLettered, 1);
    await worker.stop();
});

void test("R4: un trabajo activo al vencer el plazo de cierre se reasigna y cuenta como intento fallido", async () => {
    const harness = createMemoryHarness();
    const stuck = new Promise<never>(() => undefined);
    const first = harness.createWorker({ shutdownTimeoutMs: 1000 });
    first.register("n", () => stuck);
    await first.start();
    await harness.queue.enqueue("n", {}, { jobId: "s1" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await harness.queue.stats()).active, 1);
    const stopping = first.stop();
    harness.clock.advanceBy(1000);
    await stopping;
    assert.equal((await harness.queue.stats()).active, 0);

    const attempts: number[] = [];
    const second = harness.createWorker() as InMemoryJobWorker;
    second.register("n", (job) => {
        attempts.push(job.attempt);
        return Promise.resolve(ack());
    });
    await second.start();
    harness.clock.advanceToNext();
    await second.drain();
    assert.deepEqual(attempts, [2]);
    await second.stop();
});

void test("R2: el doble no ejecuta a la vez el mismo trabajo en dos workers", async () => {
    const harness = createMemoryHarness();
    const runs = new Map<string, number>();
    const workers = [harness.createWorker({ concurrency: 3 }), harness.createWorker({ concurrency: 3 })];
    for (const worker of workers) {
        worker.register("n", (job) => {
            runs.set(job.id, (runs.get(job.id) ?? 0) + 1);
            return Promise.resolve(ack());
        });
        await worker.start();
    }
    for (let index = 0; index < 20; index++) await harness.queue.enqueue("n", {}, { jobId: `j${String(index)}` });
    await (workers[0] as InMemoryJobWorker).drain();
    assert.equal(runs.size, 20);
    assert.ok([...runs.values()].every((count) => count === 1));
    assert.equal((await harness.queue.stats()).workers, 2);
    for (const worker of workers) await worker.stop();
});
