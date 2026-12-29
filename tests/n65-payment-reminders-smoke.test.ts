import { test } from "node:test";
import assert from "node:assert/strict";
import { SchedulePaymentReminders } from "../src/application/use-cases/notifications/schedule-payment-reminders.js";
import { createPaymentReminderHandler } from "../src/application/use-cases/notifications/process-payment-reminders.js";
import { PAYMENT_REMINDER_JOB } from "../src/application/payment-reminder-job.js";
import { AccountType } from "../src/domain/enums.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { POLICY } from "./support/card-cutoff-support.js";
import { rows, type EntitiesApp } from "./support/entities-support.js";
import { reminderDeps } from "./support/payment-reminders.js";
import { withDebtWorld, type DebtWorld } from "./support/personal-debt-http.js";

void test("N65 R20: preferencia, deuda con fecha, barrido, bandeja y sin duplicado", async () => {
    const now = new Date("2026-12-15T18:00:00Z");
    const due = "2026-12-20";
    const scenario = async (w: DebtWorld, app: EntitiesApp) => {
        const preferences = `/api/v1/usuarios/${w.ana.user.id}/preferencias`;
        await w.ok(w.call("PATCH", preferences, w.ana, { reminderLeadDays: 7 }), 200);
        const accountId = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: await w.contact(w.ana, "Primo"),
                concept: "Cena",
                amountInCents: 500,
                source: { type: "NEW_EXPENSE", accountId, spentInCents: 500, description: "Cena" },
                dueDate: due,
            }),
        );

        const queue = new InMemoryJobQueue({ policy: POLICY, maxPayloadBytes: 65_536 });
        const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
        worker.register(
            PAYMENT_REMINDER_JOB,
            createPaymentReminderHandler(reminderDeps(app.repos, { now: () => now })),
        );
        await worker.start();
        try {
            const scheduler = new SchedulePaymentReminders(app.repos.userRepository, queue, {
                batch: 50,
                enqueueTimeoutMs: 1000,
            });
            const inbox = async () => rows(await w.ok(w.call("GET", "/api/v1/notificaciones?limit=100", w.ana), 200));
            for (let sweep = 0; sweep < 2; sweep += 1) {
                const report = await scheduler.execute({ now });
                assert.equal(report.failed, 0);
                await worker.drain();
                const found = await inbox();
                assert.deepEqual(
                    found.map((item) => [item.type, item.personalDebtId, item.dueDate, item.amountInCents]),
                    [["DEBT_COLLECTION_REMINDER", debt.id, due, 500]],
                );
            }
        } finally {
            await worker.stop();
            await queue.close();
        }
    };
    await withDebtWorld(scenario, { now: () => now });
});
