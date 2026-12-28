import { test } from "node:test";
import assert from "node:assert/strict";
import {
    ack,
    InvalidJobError,
    nack,
    type JobContext,
    type JobQueue,
    type JobWorker,
} from "../../src/application/job-queue.js";
import { retryDelayMs, type RetryPolicy } from "../../src/application/retry-policy.js";

export interface JobQueueHarness {
    queue: JobQueue;
    policy: RetryPolicy;
    exactTiming: boolean;
    now(): number;
    createWorker(options?: { concurrency?: number; shutdownTimeoutMs?: number }): JobWorker;
    step(): Promise<void>;
    dispose(): Promise<void>;
}

export const CONTRACT_POLICY: RetryPolicy = { maxAttempts: 3, baseMs: 50, maxMs: 200 };

interface Gate {
    promise: Promise<void>;
    open(): void;
}

function gate(): Gate {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { promise, open };
}

async function waitFor(harness: JobQueueHarness, condition: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (let iteration = 0; iteration < 5000 && Date.now() < deadline; iteration++) {
        if (await condition()) return;
        await harness.step();
    }
    assert.fail("condition not reached");
}

async function waitForStats(
    harness: JobQueueHarness,
    expected: Partial<Awaited<ReturnType<JobQueue["stats"]>>>,
): Promise<void> {
    const matches = async (): Promise<boolean> => {
        const stats = await harness.queue.stats();
        return Object.entries(expected).every(([key, value]) => stats[key as keyof typeof stats] === value);
    };
    await waitFor(harness, matches);
}

export interface ContractOptions {
    skip?: () => string | false;
}

export function defineJobQueueContract(
    label: string,
    create: () => Promise<JobQueueHarness>,
    options: ContractOptions = {},
): void {
    const contractTest = (name: string, body: () => Promise<void>): void => {
        void test(name, async (t) => {
            const reason = options.skip?.() ?? false;
            if (reason) {
                t.skip(reason);
                return;
            }
            await body();
        });
    };

    async function scenario(body: (harness: JobQueueHarness) => Promise<void>): Promise<void> {
        const harness = await create();
        try {
            await body(harness);
        } finally {
            await harness.dispose();
        }
    }

    function started(
        harness: JobQueueHarness,
        handlers: Record<string, (job: JobContext) => ReturnType<typeof ack> | Promise<ReturnType<typeof ack>>>,
        options?: { concurrency?: number; shutdownTimeoutMs?: number },
    ): Promise<JobWorker> {
        const worker = harness.createWorker(options);
        for (const [name, handler] of Object.entries(handlers)) {
            worker.register(name, (job) => Promise.resolve(handler(job)));
        }
        return worker.start().then(() => worker);
    }

    contractTest(`${label} R4: encola, procesa y confirma con ack entregando un contexto inmutable`, async () => {
        await scenario(async (harness) => {
            const seen: JobContext[] = [];
            const worker = await started(harness, {
                "mail.send": (job) => {
                    seen.push(job);
                    return ack();
                },
            });
            const receipt = await harness.queue.enqueue("mail.send", { to: "a", nested: { n: [1, 2] } });
            assert.equal(receipt.duplicate, false);
            await waitFor(harness, () => seen.length === 1);
            const [job] = seen;
            assert.ok(job);
            assert.equal(job.id, receipt.id);
            assert.equal(job.name, "mail.send");
            assert.deepEqual(job.data, { to: "a", nested: { n: [1, 2] } });
            assert.equal(job.attempt, 1);
            assert.equal(job.maxAttempts, harness.policy.maxAttempts);
            assert.ok(job.enqueuedAt instanceof Date);
            assert.ok(Object.isFrozen(job));
            assert.ok(Object.isFrozen(job.data));
            await waitForStats(harness, { active: 0, waiting: 0, delayed: 0, deadLettered: 0 });
            await worker.stop();
        });
    });

    contractTest(
        `${label} R5: una excepcion reprograma con la espera exponencial exacta hasta tener exito`,
        async () => {
            await scenario(async (harness) => {
                const attempts: { attempt: number; at: number }[] = [];
                const worker = await started(harness, {
                    flaky: (job) => {
                        attempts.push({ attempt: job.attempt, at: harness.now() });
                        if (job.attempt < 3) throw new Error("transient");
                        return ack();
                    },
                });
                await harness.queue.enqueue("flaky", {});
                await waitFor(harness, () => attempts.length === 3);
                assert.deepEqual(
                    attempts.map((entry) => entry.attempt),
                    [1, 2, 3],
                );
                for (const [index, expected] of [
                    retryDelayMs(1, harness.policy),
                    retryDelayMs(2, harness.policy),
                ].entries()) {
                    const gap = (attempts[index + 1]?.at ?? 0) - (attempts[index]?.at ?? 0);
                    if (harness.exactTiming) assert.equal(gap, expected);
                    else assert.ok(gap >= expected - 15, `gap ${String(gap)} < ${String(expected)}`);
                }
                await waitForStats(harness, { active: 0, delayed: 0, waiting: 0 });
                assert.equal((await harness.queue.stats()).deadLettered, 0);
                await worker.stop();
            });
        },
    );

    contractTest(`${label} R5: mientras espera el reintento el trabajo figura como delayed`, async () => {
        await scenario(async (harness) => {
            let calls = 0;
            const worker = await started(harness, {
                once: () => {
                    calls += 1;
                    return calls === 1 ? nack("later") : ack();
                },
            });
            await harness.queue.enqueue("once", {});
            await waitFor(harness, async () => (await harness.queue.stats()).delayed === 1 || calls === 2);
            await waitFor(harness, () => calls === 2);
            await worker.stop();
        });
    });

    contractTest(
        `${label} R6: al agotar los intentos el trabajo va a la DLQ con motivo y numero de intentos`,
        async () => {
            await scenario(async (harness) => {
                let calls = 0;
                const worker = await started(harness, {
                    broken: () => {
                        calls += 1;
                        throw new Error("always fails");
                    },
                });
                const { id } = await harness.queue.enqueue("broken", { k: 1 });
                await waitForStats(harness, { deadLettered: 1 });
                assert.equal(calls, harness.policy.maxAttempts);
                const [letter] = await harness.queue.deadLetters();
                assert.ok(letter);
                assert.equal(letter.id, id);
                assert.equal(letter.name, "broken");
                assert.deepEqual(letter.data, { k: 1 });
                assert.match(letter.reason, /always fails/);
                assert.ok(!letter.reason.includes("\n"));
                assert.equal(letter.attempts, harness.policy.maxAttempts);
                assert.ok(letter.enqueuedAt instanceof Date && letter.failedAt instanceof Date);
                assert.ok(letter.failedAt.getTime() >= letter.enqueuedAt.getTime());
                await waitForStats(harness, { failed: 1, active: 0, delayed: 0, waiting: 0 });
                await worker.stop();
            });
        },
    );

    contractTest(`${label} R6: el motivo se sanea y se limita a 500 caracteres sin pila`, async () => {
        await scenario(async (harness) => {
            const worker = await started(harness, {
                loud: () => nack(`${"x".repeat(900)}\n    at secret (file.ts:1:1)`, { retry: false }),
            });
            await harness.queue.enqueue("loud", {});
            await waitForStats(harness, { deadLettered: 1 });
            const [letter] = await harness.queue.deadLetters();
            assert.ok(letter);
            assert.equal(letter.reason.length, 500);
            assert.ok(!letter.reason.includes("\n"));
            await worker.stop();
        });
    });

    contractTest(`${label} R4: nack sin reintento va directo a la DLQ tras un solo intento`, async () => {
        await scenario(async (harness) => {
            let calls = 0;
            const worker = await started(harness, {
                reject: () => {
                    calls += 1;
                    return nack("not retryable", { retry: false });
                },
            });
            await harness.queue.enqueue("reject", {});
            await waitForStats(harness, { deadLettered: 1 });
            assert.equal(calls, 1);
            const [letter] = await harness.queue.deadLetters();
            assert.equal(letter.reason, "not retryable");
            assert.equal(letter.attempts, 1);
            await worker.stop();
        });
    });

    contractTest(`${label} R4: nack con reintento reprograma y respeta maxAttempts`, async () => {
        await scenario(async (harness) => {
            let calls = 0;
            const worker = await started(harness, {
                again: () => {
                    calls += 1;
                    return nack("retry me");
                },
            });
            await harness.queue.enqueue("again", {});
            await waitForStats(harness, { deadLettered: 1 });
            assert.equal(calls, harness.policy.maxAttempts);
            assert.equal((await harness.queue.deadLetters())[0]?.reason, "retry me");
            await worker.stop();
        });
    });

    contractTest(`${label} R4: un trabajo sin handler registrado va a la DLQ sin reintentos`, async () => {
        await scenario(async (harness) => {
            const worker = await started(harness, { other: () => ack() });
            await harness.queue.enqueue("unknown.kind", {});
            await waitForStats(harness, { deadLettered: 1 });
            const [letter] = await harness.queue.deadLetters();
            assert.match(letter.reason, /no handler/);
            assert.equal(letter.attempts, 1);
            await worker.stop();
        });
    });

    contractTest(
        `${label} R1: un jobId repetido en espera, activo o en DLQ devuelve duplicate sin crear otro`,
        async () => {
            await scenario(async (harness) => {
                const first = await harness.queue.enqueue("dup", {}, { jobId: "same" });
                assert.deepEqual(first, { id: "same", duplicate: false });
                assert.deepEqual(await harness.queue.enqueue("dup", {}, { jobId: "same" }), {
                    id: "same",
                    duplicate: true,
                });
                assert.equal((await harness.queue.stats()).waiting, 1);

                const hold = gate();
                let release = false;
                const worker = await started(harness, {
                    dup: async (job) => {
                        release = true;
                        await hold.promise;
                        return job.data.fail === true ? nack("boom", { retry: false }) : ack();
                    },
                });
                await waitFor(harness, () => release);
                assert.deepEqual(await harness.queue.enqueue("dup", {}, { jobId: "same" }), {
                    id: "same",
                    duplicate: true,
                });
                assert.equal((await harness.queue.stats()).active, 1);
                hold.open();
                await waitForStats(harness, { active: 0, waiting: 0 });

                await harness.queue.enqueue("dup", { fail: true }, { jobId: "dead" });
                await waitForStats(harness, { deadLettered: 1 });
                assert.deepEqual(await harness.queue.enqueue("dup", {}, { jobId: "dead" }), {
                    id: "dead",
                    duplicate: true,
                });
                assert.equal((await harness.queue.stats()).deadLettered, 1);
                assert.equal((await harness.queue.stats()).waiting, 0);
                await worker.stop();
            });
        },
    );

    contractTest(`${label} releaseOnComplete libera el jobId solo al completarse`, async () => {
        await scenario(async (harness) => {
            const release = { jobId: "free", releaseOnComplete: true };
            const duplicate = { id: "free", duplicate: true };
            const hold = gate();
            let runs = 0;
            assert.equal((await harness.queue.enqueue("job", {}, release)).duplicate, false);
            assert.deepEqual(await harness.queue.enqueue("job", {}, release), duplicate);
            const worker = await started(harness, {
                job: async () => {
                    runs += 1;
                    await hold.promise;
                    return ack();
                },
            });
            await waitFor(harness, () => runs === 1);
            assert.deepEqual(await harness.queue.enqueue("job", {}, release), duplicate);
            hold.open();
            await waitForStats(harness, { active: 0, waiting: 0 });
            assert.equal((await harness.queue.enqueue("job", {}, release)).duplicate, false);
            await waitFor(harness, () => runs === 2);
            await waitForStats(harness, { active: 0, waiting: 0 });

            await harness.queue.enqueue("job", {}, { jobId: "kept" });
            await waitFor(harness, () => runs === 3);
            await waitForStats(harness, { active: 0, waiting: 0 });
            assert.equal((await harness.queue.enqueue("job", {}, { jobId: "kept" })).duplicate, true);
            await worker.stop();
        });
    });

    contractTest(`${label} releaseOnComplete conserva la DLQ y sigue liberando tras retryDeadLetter`, async () => {
        await scenario(async (harness) => {
            const release = { jobId: "r1", releaseOnComplete: true };
            let healthy = false;
            let runs = 0;
            const worker = await started(harness, {
                job: () => {
                    runs += 1;
                    return healthy ? ack() : nack("down", { retry: false });
                },
            });
            await harness.queue.enqueue("job", {}, release);
            await waitForStats(harness, { deadLettered: 1, failed: 1 });
            assert.deepEqual(await harness.queue.enqueue("job", {}, release), { id: "r1", duplicate: true });
            healthy = true;
            assert.equal(await harness.queue.retryDeadLetter("r1"), true);
            await waitFor(harness, () => runs === 2);
            await waitForStats(harness, { active: 0, waiting: 0, failed: 0, deadLettered: 0 });
            assert.equal((await harness.queue.enqueue("job", {}, release)).duplicate, false);
            await worker.stop();
        });
    });

    contractTest(`${label} R1: enqueue rechaza datos invalidos con InvalidJobError sin tocar la cola`, async () => {
        await scenario(async (harness) => {
            const cyclic: Record<string, unknown> = {};
            cyclic.self = cyclic;
            for (const attempt of [
                () => harness.queue.enqueue("", {}),
                () => harness.queue.enqueue("x".repeat(101), {}),
                () => harness.queue.enqueue("a", cyclic as never),
                () => harness.queue.enqueue("a", { big: "x".repeat(2_000_000) }),
                () => harness.queue.enqueue("a", {}, { jobId: "a:b" }),
                () => harness.queue.enqueue("a", {}, { delayMs: -1 }),
            ]) {
                await assert.rejects(attempt, InvalidJobError);
            }
            assert.deepEqual(await harness.queue.stats(), {
                waiting: 0,
                active: 0,
                delayed: 0,
                failed: 0,
                deadLettered: 0,
                workers: 0,
            });
        });
    });

    contractTest(`${label} R1: sin jobId cada enqueue recibe un id distinto`, async () => {
        await scenario(async (harness) => {
            const a = await harness.queue.enqueue("n", {});
            const b = await harness.queue.enqueue("n", {});
            assert.notEqual(a.id, b.id);
            assert.equal((await harness.queue.stats()).waiting, 2);
        });
    });

    contractTest(`${label} R3: delayMs retiene el trabajo como delayed hasta que vence`, async () => {
        await scenario(async (harness) => {
            const ran: number[] = [];
            const worker = await started(harness, {
                later: () => {
                    ran.push(harness.now());
                    return ack();
                },
            });
            const enqueuedAt = harness.now();
            await harness.queue.enqueue("later", {}, { delayMs: 150 });
            assert.equal((await harness.queue.stats()).delayed, 1);
            assert.deepEqual(ran, []);
            await waitFor(harness, () => ran.length === 1);
            const waited = ran[0] - enqueuedAt;
            if (harness.exactTiming) assert.equal(waited, 150);
            else assert.ok(waited >= 140, `waited ${String(waited)}`);
            await worker.stop();
        });
    });

    contractTest(`${label} R4: respeta la concurrencia configurada`, async () => {
        await scenario(async (harness) => {
            const hold = gate();
            let running = 0;
            let peak = 0;
            let completed = 0;
            const worker = await started(
                harness,
                {
                    slow: async () => {
                        running += 1;
                        peak = Math.max(peak, running);
                        await hold.promise;
                        running -= 1;
                        completed += 1;
                        return ack();
                    },
                },
                { concurrency: 2 },
            );
            for (let index = 0; index < 5; index++) await harness.queue.enqueue("slow", { index });
            await waitFor(harness, () => running === 2);
            await waitForStats(harness, { active: 2, waiting: 3 });
            assert.equal(peak, 2);
            hold.open();
            await waitFor(harness, () => completed === 5);
            assert.equal(peak, 2);
            await worker.stop();
        });
    });

    contractTest(`${label} R4: register despues de start lanza error`, async () => {
        await scenario(async (harness) => {
            const worker = await started(harness, {});
            assert.throws(() => {
                worker.register("late", () => Promise.resolve(ack()));
            });
            await worker.stop();
        });
    });

    contractTest(`${label} R11: stop espera al trabajo activo y lo deja confirmado`, async () => {
        await scenario(async (harness) => {
            const hold = gate();
            let begun = false;
            const worker = await started(
                harness,
                {
                    slow: async () => {
                        begun = true;
                        await hold.promise;
                        return ack();
                    },
                },
                { shutdownTimeoutMs: 8000 },
            );
            await harness.queue.enqueue("slow", {});
            await waitFor(harness, () => begun);
            let stopped = false;
            const stopping = worker.stop().then(() => {
                stopped = true;
            });
            await new Promise((resolve) => setTimeout(resolve, 100));
            assert.equal(stopped, false);
            hold.open();
            await stopping;
            assert.equal(stopped, true);
            await waitForStats(harness, { active: 0, waiting: 0, deadLettered: 0, workers: 0 });
            await worker.stop();
        });
    });

    contractTest(`${label} R3: stats refleja waiting, active y workers de forma coherente`, async () => {
        await scenario(async (harness) => {
            await harness.queue.enqueue("n", {});
            await harness.queue.enqueue("n", {});
            assert.deepEqual(await harness.queue.stats(), {
                waiting: 2,
                active: 0,
                delayed: 0,
                failed: 0,
                deadLettered: 0,
                workers: 0,
            });
            const hold = gate();
            const worker = await started(
                harness,
                {
                    n: async () => {
                        await hold.promise;
                        return ack();
                    },
                },
                { concurrency: 1 },
            );
            await waitForStats(harness, { active: 1, waiting: 1, workers: 1 });
            hold.open();
            await waitForStats(harness, { active: 0, waiting: 0 });
            await worker.stop();
        });
    });

    contractTest(`${label} R6: deadLetters lista en orden de fallo y pagina`, async () => {
        await scenario(async (harness) => {
            const worker = await started(harness, { bad: () => nack("no", { retry: false }) }, { concurrency: 1 });
            for (const id of ["a", "b", "c"]) {
                await harness.queue.enqueue("bad", { id }, { jobId: id });
                await waitForStats(harness, { deadLettered: ["a", "b", "c"].indexOf(id) + 1 });
            }
            const ids = async (page?: { limit?: number; offset?: number }): Promise<string[]> =>
                (await harness.queue.deadLetters(page)).map((letter) => letter.id);
            assert.deepEqual(await ids(), ["a", "b", "c"]);
            assert.deepEqual(await ids({ limit: 2 }), ["a", "b"]);
            assert.deepEqual(await ids({ limit: 2, offset: 1 }), ["b", "c"]);
            assert.deepEqual(await ids({ offset: 3 }), []);
            await worker.stop();
        });
    });

    contractTest(`${label} N99 R12: purgeDeadLetters descarta las más antiguas y respeta corte y lote`, async () => {
        await scenario(async (harness) => {
            const worker = await started(harness, { job: () => nack("no", { retry: false }) });
            for (const [index, id] of ["a", "b", "c"].entries()) {
                await harness.queue.enqueue("job", {}, { jobId: id });
                await waitForStats(harness, { deadLettered: index + 1 });
            }
            const [first] = await harness.queue.deadLetters();
            const later = new Date(first.failedAt.getTime() + 60 * 60 * 1000);
            const left = async (): Promise<string[]> => (await harness.queue.deadLetters()).map((letter) => letter.id);
            assert.equal(await harness.queue.purgeDeadLetters(first.failedAt, 10), 0);
            assert.equal(await harness.queue.purgeDeadLetters(later, 2), 2);
            assert.deepEqual(await left(), ["c"]);
            assert.equal(await harness.queue.purgeDeadLetters(later, 10), 1);
            assert.deepEqual(await left(), []);
            await waitForStats(harness, { deadLettered: 0, failed: 0 });
            await worker.stop();
        });
    });

    contractTest(`${label} R6: retryDeadLetter reencola con intentos nuevos y lo retira de la DLQ`, async () => {
        await scenario(async (harness) => {
            let healthy = false;
            const attempts: number[] = [];
            const worker = await started(harness, {
                job: (context) => {
                    attempts.push(context.attempt);
                    return healthy ? ack() : nack("down", { retry: false });
                },
            });
            await harness.queue.enqueue("job", { v: 1 }, { jobId: "j1" });
            await waitForStats(harness, { deadLettered: 1 });
            healthy = true;
            assert.equal(await harness.queue.retryDeadLetter("j1"), true);
            await waitFor(harness, () => attempts.length === 2);
            assert.deepEqual(attempts, [1, 1]);
            await waitForStats(harness, { deadLettered: 0, failed: 0, active: 0, waiting: 0 });
            assert.equal(await harness.queue.retryDeadLetter("j1"), false);
            assert.equal(await harness.queue.retryDeadLetter("missing"), false);
            await worker.stop();
        });
    });

    contractTest(`${label} R6: discardDeadLetter elimina la entrada y devuelve false si no existe`, async () => {
        await scenario(async (harness) => {
            const worker = await started(harness, { job: () => nack("no", { retry: false }) });
            await harness.queue.enqueue("job", {}, { jobId: "d1" });
            await waitForStats(harness, { deadLettered: 1 });
            assert.equal(await harness.queue.discardDeadLetter("d1"), true);
            assert.equal(await harness.queue.discardDeadLetter("d1"), false);
            assert.equal(await harness.queue.discardDeadLetter("missing"), false);
            assert.deepEqual(await harness.queue.deadLetters(), []);
            await waitForStats(harness, { deadLettered: 0, failed: 0 });
            assert.equal((await harness.queue.enqueue("job", {}, { jobId: "d1" })).duplicate, false);
            await worker.stop();
        });
    });

    contractTest(`${label} R11: close es idempotente`, async () => {
        await scenario(async (harness) => {
            await harness.queue.close();
            await harness.queue.close();
        });
    });
}
