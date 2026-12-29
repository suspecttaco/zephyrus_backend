import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_CUTOFF_JOB, cardCutOffJobId } from "../src/application/card-cutoff-job.js";
import { createCardCutoffReminderHandler } from "../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { ScheduleCardCutoffReminders } from "../src/application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { MovementType } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { RecordingQueue, cutoffWorld } from "./support/card-cutoff-support.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const DAY_MS = 86_400_000;

async function runDays(from: string, days: number) {
    const world = await cutoffWorld();
    const queue = new RecordingQueue();
    let current = new Date(`${from}T18:00:00Z`);
    const now = () => current;
    const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
    worker.register(
        CARD_CUTOFF_JOB,
        createCardCutoffReminderHandler({
            zones: fixedTimeZoneResolver(),
            accounts: world.repos.accountRepository,
            preferences: world.repos.userPreferencesRepository,
            purchases: world.repos.installmentPurchaseRepository,
            notifications: world.repos.notificationRepository,
            now,
        }),
    );
    await worker.start();
    const scheduler = new ScheduleCardCutoffReminders(
        world.repos.accountRepository,
        queue,
        {
            batch: 200,
            enqueueTimeoutMs: 200,
        },
        world.repos.userPreferencesRepository,
    );
    return {
        ...world,
        queue,
        scheduler,
        worker,
        async advance() {
            const timeline: string[] = [];
            for (let index = 0; index < days; index += 1) {
                await scheduler.execute({ now: current });
                await worker.drain();
                timeline.push(current.toISOString().slice(0, 10));
                current = new Date(current.getTime() + DAY_MS);
            }
            return timeline;
        },
        async dates(userId = world.DEMO_USER_ID, accountId?: string) {
            const page = await world.repos.notificationRepository.search({ userId, page: 1, limit: 100 });
            return page.items
                .filter((item) => accountId === undefined || item.accountId === accountId)
                .map((item) => item.cutOffDate)
                .sort();
        },
        stop: () => worker.stop(),
    };
}

void test("R8: avanzando dia a dia hay exactamente un aviso por fecha de corte, incluido febrero con dia 31", async () => {
    const run = await runDays("2026-01-20", 45);
    try {
        const card = await run.card(31, { spent: 50_000 });
        await run.advance();
        assert.deepEqual(await run.dates(), ["2026-01-31", "2026-02-28"]);
        assert.ok(
            run.queue.recorded.every(
                (job) => job.options?.jobId === cardCutOffJobId(card.id, job.data.cutOffDate as string),
            ),
        );
    } finally {
        await run.stop();
    }
});

void test("R8: el bisiesto avisa del 29 y el cruce de anio produce un aviso nuevo por mes", async () => {
    const run = await runDays("2027-12-10", 110);
    try {
        const card = await run.card(31, { spent: 10_000 });
        await run.advance();
        assert.deepEqual(await run.dates(), ["2027-12-31", "2028-01-31", "2028-02-29", "2028-03-31"]);
        assert.equal((await run.dates(run.DEMO_USER_ID, card.id)).length, 4);
    } finally {
        await run.stop();
    }
});

void test("R8: los cortes pasados no generan avisos retroactivos y una cuenta nueva dentro de la ventana avisa una vez", async () => {
    const run = await runDays("2026-12-16", 3);
    try {
        await run.card(15, { spent: 10_000 });
        await run.advance();
        assert.deepEqual(await run.dates(), []);
        const inWindow = await runDays("2026-12-13", 5);
        try {
            await inWindow.card(15, { spent: 10_000 });
            await inWindow.advance();
            assert.deepEqual(await inWindow.dates(), ["2026-12-15"]);
        } finally {
            await inWindow.stop();
        }
    } finally {
        await run.stop();
    }
});

void test("R8: con saldo cero durante toda la ventana no hay aviso", async () => {
    const run = await runDays("2026-12-11", 3);
    try {
        await run.card(15);
        await run.advance();
        assert.deepEqual(await run.dates(), []);
    } finally {
        await run.stop();
    }
});

void test("un barrido sin deuda no bloquea el aviso: tras el gasto, el siguiente barrido avisa una sola vez", async () => {
    const world = await runDays("2026-12-13", 1);
    try {
        const card = await world.card(15);
        const sweep = async () => {
            const report = await world.scheduler.execute({ now: new Date("2026-12-13T18:00:00Z") });
            await world.worker.drain();
            return report;
        };
        assert.equal((await sweep()).enqueued, 1);
        assert.deepEqual(await world.dates(), []);

        card.applyMovement(MovementType.EXPENSE, Money.fromCents(12_500));
        await world.repos.accountRepository.save(card);
        assert.equal((await sweep()).enqueued, 1);
        assert.deepEqual(await world.dates(), ["2026-12-15"]);

        assert.equal((await sweep()).enqueued, 1);
        assert.deepEqual(await world.dates(), ["2026-12-15"]);
    } finally {
        await world.stop();
    }
});
