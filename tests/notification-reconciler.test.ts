import { test } from "node:test";
import assert from "node:assert/strict";
import { NotificationReconciler } from "../src/application/use-cases/notifications/notification-reconciler.js";
import type { ReconcileReport } from "../src/application/use-cases/notifications/reconcile-notifications.js";
import { FakeClock } from "./support/fake-clock.js";

const report = (found = 0): ReconcileReport => ({ found, enqueued: found, duplicates: 0, failed: 0 });

function build(run: () => Promise<ReconcileReport>) {
    const clock = new FakeClock();
    const logs: string[] = [];
    const reconciler = new NotificationReconciler({
        run,
        intervalMs: 1000,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        log: (message) => logs.push(message),
    });
    return { clock, logs, reconciler };
}

function entryOf(line: string): Record<string, unknown> {
    const { at: _at, ...rest } = JSON.parse(line) as Record<string, unknown>;
    return rest;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

void test("R9: start ejecuta un ciclo enseguida y programa el siguiente a intervalMs", async () => {
    let runs = 0;
    const { clock, reconciler } = build(() => {
        runs += 1;
        return Promise.resolve(report());
    });
    reconciler.start();
    await settle();
    assert.equal(runs, 1);
    assert.equal(clock.pending(), 1);
    clock.advanceBy(999);
    await settle();
    assert.equal(runs, 1);
    clock.advanceBy(1);
    await settle();
    assert.equal(runs, 2);
    await reconciler.stop();
});

void test("R9: start es idempotente y no lanza dos ciclos", async () => {
    let runs = 0;
    const { reconciler } = build(() => {
        runs += 1;
        return Promise.resolve(report());
    });
    reconciler.start();
    reconciler.start();
    await settle();
    assert.equal(runs, 1);
    await reconciler.stop();
});

void test("R9: un ciclo lento no se solapa: el siguiente se programa al terminar", async () => {
    let active = 0;
    let maxActive = 0;
    let release: () => void = () => undefined;
    const { clock, reconciler } = build(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((resolve) => {
            release = resolve;
        });
        active -= 1;
        return report();
    });
    reconciler.start();
    await settle();
    assert.equal(clock.pending(), 0);
    clock.advanceBy(10_000);
    await settle();
    assert.equal(maxActive, 1);
    release();
    await settle();
    assert.equal(clock.pending(), 1);
    await reconciler.stop();
});

void test("R9: un error se registra sin ids ni datos y no rompe el ciclo", async () => {
    let runs = 0;
    const { clock, logs, reconciler } = build(() => {
        runs += 1;
        return runs === 1 ? Promise.reject(new Error("secret detail 123")) : Promise.resolve(report(2));
    });
    reconciler.start();
    await settle();
    assert.deepEqual(logs.map(entryOf), [
        { level: "error", event: "reconcile_sweep_failed", sweep: "reconcile", error: "Error" },
    ]);
    clock.advanceBy(1000);
    await settle();
    assert.equal(runs, 2);
    assert.deepEqual(entryOf(logs[1]), {
        level: "info",
        event: "reconcile_swept",
        sweep: "reconcile",
        found: 2,
        enqueued: 2,
        duplicates: 0,
        failed: 0,
    });
    assert.ok(!logs.join("\n").includes("secret"));
    await reconciler.stop();
});

void test("R9: stop cancela el temporizador, espera el ciclo en curso y es idempotente", async () => {
    let release: () => void = () => undefined;
    let finished = false;
    const { clock, reconciler } = build(async () => {
        await new Promise<void>((resolve) => {
            release = resolve;
        });
        finished = true;
        return report();
    });
    reconciler.start();
    await settle();
    const stopping = reconciler.stop();
    await settle();
    assert.equal(finished, false);
    release();
    await stopping;
    assert.equal(finished, true);
    assert.equal(clock.pending(), 0);
    await reconciler.stop();
    assert.equal(clock.pending(), 0);
});

void test("R9: stop con un temporizador pendiente lo cancela y no habra mas ciclos", async () => {
    let runs = 0;
    const { clock, reconciler } = build(() => {
        runs += 1;
        return Promise.resolve(report());
    });
    reconciler.start();
    await settle();
    assert.equal(clock.pending(), 1);
    await reconciler.stop();
    assert.equal(clock.pending(), 0);
    clock.advanceBy(10_000);
    await settle();
    assert.equal(runs, 1);
});
