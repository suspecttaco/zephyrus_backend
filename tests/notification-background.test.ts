import { test } from "node:test";
import assert from "node:assert/strict";
import {
    createNotificationBackground,
    composeBackground,
} from "../src/infrastructure/notifications/notification-runtime.js";
import { loadNotificationConfig } from "../src/infrastructure/notifications/notification-config.js";
import { workerShutdownSteps } from "../src/infrastructure/shutdown-steps.js";
import { InMemoryJobQueue } from "../src/infrastructure/queue/memory-job-queue.js";
import { seedInstallmentPurchase } from "./helpers.js";
import { cutoffWorld } from "./support/card-cutoff-support.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

void test("R14: el background compuesto arranca y detiene los barridos", async () => {
    const calls: string[] = [];
    const part = (name: string) => ({
        start: () => {
            calls.push(`start ${name}`);
        },
        stop: () => {
            calls.push(`stop ${name}`);
            return Promise.resolve();
        },
    });
    const background = composeBackground([part("a"), part("b")]);
    background.start();
    await background.stop();
    assert.deepEqual(calls, ["start a", "start b", "stop a", "stop b"]);
});

void test("R14: si un componente falla al parar el otro igual se detiene y se relanza el error", async () => {
    let stoppedSecond = false;
    const background = composeBackground([
        { start: () => undefined, stop: () => Promise.reject(new Error("first failed")) },
        {
            start: () => undefined,
            stop: async () => {
                await settle();
                stoppedSecond = true;
            },
        },
    ]);
    await assert.rejects(background.stop(), /first failed/);
    assert.equal(stoppedSecond, true);
});

void test("R14: createNotificationBackground barre cortes y recuperacion y se detiene sin dejar temporizadores", async () => {
    const world = await cutoffWorld();
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 }, maxPayloadBytes: 65_536 });
    const logs: string[] = [];
    const config = { ...loadNotificationConfig({}), cutoffScanIntervalMs: 3_600_000 };
    const { background } = createNotificationBackground({
        zones: fixedTimeZoneResolver(),
        config,
        queue,
        notifications: world.repos.notificationRepository,
        accounts: world.repos.accountRepository,
        purchases: world.repos.installmentPurchaseRepository,
        users: world.repos.userRepository,
        preferences: world.repos.userPreferencesRepository,
        enqueueTimeoutMs: 200,
        now: () => new Date("2026-12-13T18:00:00Z"),
        log: (message) => logs.push(message),
    });
    await world.card(15, { spent: 5_000 });
    background.start();
    await settle();
    await settle();
    await background.stop();
    assert.ok(
        logs.some((line) => {
            const entry = JSON.parse(line) as Record<string, unknown>;
            return (
                entry.event === "reconcile_swept" &&
                entry.sweep === "cutoffs" &&
                entry.found === 1 &&
                entry.enqueued === 1
            );
        }),
        logs.join("\n"),
    );
    assert.ok(
        logs.some((line) => {
            const entry = JSON.parse(line) as Record<string, unknown>;
            return entry.sweep === "payment-reminders" && entry.found === 2 && entry.enqueued === 2;
        }),
        logs.join("\n"),
    );
    assert.equal((await queue.stats()).waiting, 3);
});

void test("R14: un error de lectura de cuentas lo registra el barrido y no detiene el de recuperacion", async () => {
    const world = await cutoffWorld();
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 }, maxPayloadBytes: 65_536 });
    const logs: string[] = [];
    const accounts = Object.assign(
        Object.create(world.repos.accountRepository) as typeof world.repos.accountRepository,
        {
            findCreditWithCutOff: () => Promise.reject(new Error("db down")),
        },
    );
    const { background, reconcile } = createNotificationBackground({
        zones: fixedTimeZoneResolver(),
        config: loadNotificationConfig({}),
        queue,
        notifications: world.repos.notificationRepository,
        accounts,
        purchases: world.repos.installmentPurchaseRepository,
        users: world.repos.userRepository,
        preferences: world.repos.userPreferencesRepository,
        enqueueTimeoutMs: 200,
        log: (message) => logs.push(message),
    });
    background.start();
    await settle();
    await settle();
    await background.stop();
    assert.ok(
        logs.some((line) => {
            const entry = JSON.parse(line) as Record<string, unknown>;
            return entry.event === "reconcile_sweep_failed" && entry.sweep === "cutoffs" && entry.error === "Error";
        }),
        logs.join("\n"),
    );
    assert.deepEqual(await reconcile.execute({ now: new Date() }), { found: 0, enqueued: 0, duplicates: 0, failed: 0 });
});

void test("R14: al apagar el worker embebido el background se detiene antes que el worker", async () => {
    const order: string[] = [];
    const steps = workerShutdownSteps({
        background: {
            stop: () => {
                order.push("background");
                return Promise.resolve();
            },
        },
        worker: {
            stop: () => {
                order.push("worker");
                return Promise.resolve();
            },
        },
        queue: { close: () => Promise.resolve() },
    });
    for (const step of steps) await step.run();
    assert.deepEqual(order, ["background", "worker"]);
});

void test("R7: el tercer barrido encola las mensualidades vencidas al arrancar y se detiene limpio", async () => {
    const world = await cutoffWorld();
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 }, maxPayloadBytes: 65_536 });
    const logs: string[] = [];
    const card = await world.card(15, { spent: 0 });
    await seedInstallmentPurchase(world.repos, {
        accountId: card.id,
        description: "TV",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    const { background } = createNotificationBackground({
        zones: fixedTimeZoneResolver(),
        config: loadNotificationConfig({}),
        queue,
        notifications: world.repos.notificationRepository,
        accounts: world.repos.accountRepository,
        purchases: world.repos.installmentPurchaseRepository,
        users: world.repos.userRepository,
        preferences: world.repos.userPreferencesRepository,
        enqueueTimeoutMs: 200,
        now: () => new Date(Date.now() + 60 * 86_400_000),
        log: (message) => logs.push(message),
    });
    background.start();
    await settle();
    await settle();
    await background.stop();
    assert.ok(
        logs.some((line) => {
            const entry = JSON.parse(line) as Record<string, unknown>;
            return entry.event === "reconcile_swept" && entry.sweep === "installment-charges" && entry.enqueued === 1;
        }),
        logs.join("\n"),
    );
});
