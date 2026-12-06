import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueBestEffort } from "../src/application/enqueue-best-effort.js";
import type { JobData, JobQueue } from "../src/application/job-queue.js";

function queueWith(enqueue: JobQueue["enqueue"]): JobQueue {
    return { driver: "memory", enqueue } as unknown as JobQueue;
}

void test("R9: enqueueBestEffort encola y no registra nada si todo va bien", async () => {
    const calls: [string, JobData][] = [];
    const logged: unknown[] = [];
    const queue = queueWith((name, data) => {
        calls.push([name, data]);
        return Promise.resolve({ id: "1", duplicate: false });
    });
    await enqueueBestEffort(queue, "n", { a: 1 }, (_, error) => logged.push(error), 100);
    assert.deepEqual(calls, [["n", { a: 1 }]]);
    assert.deepEqual(logged, []);
});

void test("R9: un rechazo se registra con el nombre y sin los datos, y no se propaga", async () => {
    const logged: [string, unknown][] = [];
    const queue = queueWith(() => Promise.reject(new Error("boom")));
    await enqueueBestEffort(queue, "n", { secret: "SECRETSENTINEL" }, (name, error) => logged.push([name, error]), 100);
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.[0], "n");
    assert.ok(!JSON.stringify(logged).includes("SECRETSENTINEL"));
});

void test("R9: un enqueue colgado vuelve en el plazo y el rechazo tardío se absorbe", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
        const logged: unknown[] = [];
        let lateRejection = false;
        const queue = queueWith(
            () =>
                new Promise((_, reject) => {
                    setTimeout(() => {
                        lateRejection = true;
                        reject(new Error("late"));
                    }, 120);
                }),
        );
        await enqueueBestEffort(queue, "n", {}, (_, error) => logged.push(error), 40);
        assert.equal(lateRejection, false, "vuelve en el plazo, antes de que la cola falle");
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.deepEqual(unhandled, []);
        assert.ok(logged.length >= 1);
    } finally {
        process.off("unhandledRejection", listener);
    }
});

void test("R9: un log que lanza tampoco rompe al productor", async () => {
    const queue = queueWith(() => Promise.reject(new Error("boom")));
    await enqueueBestEffort(
        queue,
        "n",
        {},
        () => {
            throw new Error("log failed");
        },
        50,
    );
});
