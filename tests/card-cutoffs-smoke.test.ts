import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_CUTOFF_JOB } from "../src/application/card-cutoff-job.js";
import { createCardCutoffReminderHandler } from "../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { ScheduleCardCutoffReminders } from "../src/application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import type { Actor, Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const CUTOFFS = "/api/v1/cuentas/cortes";

void test("R17: el flujo completo de cortes y avisos sobre el servidor real en memoria con reloj inyectado", async () => {
    let current = new Date("2026-12-13T18:00:00Z");
    await withInstallmentWorld(
        async (world, app) => {
            const queue = new InMemoryJobQueue({
                policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 },
                maxPayloadBytes: 65_536,
            });
            const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
            worker.register(
                CARD_CUTOFF_JOB,
                createCardCutoffReminderHandler({
                    zones: fixedTimeZoneResolver(),
                    accounts: app.repos.accountRepository,
                    preferences: app.repos.userPreferencesRepository,
                    purchases: app.repos.installmentPurchaseRepository,
                    notifications: app.repos.notificationRepository,
                    now: () => current,
                }),
            );
            await worker.start();
            const scheduler = new ScheduleCardCutoffReminders(
                app.repos.accountRepository,
                queue,
                {
                    batch: 200,
                    enqueueTimeoutMs: 500,
                },
                app.repos.userPreferencesRepository,
            );
            const sweep = async () => {
                const report = await scheduler.execute({ now: current });
                await worker.drain();
                return report;
            };
            const seed = async (owner: Actor, name: string, cutOffDay: number | null, type = AccountType.CREDIT) => {
                const account = Account.create({
                    id: randomUUID(),
                    userId: owner.user.id,
                    name,
                    type,
                    creditLimitInCents: type === AccountType.CREDIT ? 500_000 : undefined,
                    cutOffDay,
                });
                await app.repos.accountRepository.save(account);
                return account;
            };
            const spend = async (owner: Actor, accountId: string, amountInCents: number) => {
                const reply = await app.call("POST", `/api/v1/cuentas/${accountId}/movimientos`, owner, {
                    type: "EXPENSE",
                    amountInCents,
                    category: "GROCERIES",
                    description: "compra",
                });
                assert.equal(reply.status, 201, JSON.stringify(reply.body));
            };
            const inbox = async (who: Actor) =>
                (await app.call("GET", "/api/v1/notificaciones?tipo=CARD_CUTOFF_REMINDER", who)).body.data as Body[];
            try {
                const visa = await seed(world.ana, "Visa", 15);
                const fin = await seed(world.ana, "Fin de mes", 31);
                const limpia = await seed(world.ana, "Limpia", 14);
                await seed(world.ana, "Sin corte", null);
                const nomina = await seed(world.ana, "Nomina", 20, AccountType.DEBIT);
                const ajena = await seed(world.beto, "Ajena", 14);
                await spend(world.ana, visa.id, 125_000);
                await spend(world.ana, fin.id, 40_000);
                await spend(world.beto, ajena.id, 9_000);

                const list = await app.call("GET", CUTOFFS, world.ana);
                assert.equal(list.status, 200);
                assert.deepEqual(
                    (list.body as unknown as Body[]).map((row) => [row.name, row.nextCutOffDate, row.daysUntilCutOff]),
                    [
                        ["Limpia", "2026-12-14", 1],
                        ["Visa", "2026-12-15", 2],
                        ["Nomina", "2026-12-20", 7],
                        ["Fin de mes", "2026-12-31", 18],
                    ],
                );
                const week = await app.call("GET", `${CUTOFFS}?dias=7`, world.ana);
                assert.deepEqual(
                    (week.body as unknown as Body[]).map((row) => row.accountId),
                    [limpia.id, visa.id, nomina.id],
                );
                assert.deepEqual((await app.call("GET", `${CUTOFFS}?dias=0`, world.ana)).body, []);

                assert.deepEqual(await sweep(), { found: 3, enqueued: 3, duplicates: 0, failed: 0 });
                const mine = await inbox(world.ana);
                assert.equal(mine.length, 1);
                assert.deepEqual(
                    [mine[0].type, mine[0].accountId, mine[0].cutOffDate, mine[0].amountInCents],
                    ["CARD_CUTOFF_REMINDER", visa.id, "2026-12-15", 125_000],
                );
                assert.equal(
                    mine[0].message,
                    "Tu tarjeta Visa corta el 15/12/2026 (en 2 días). Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
                );
                assert.equal(mine[0].settlementId, null);
                assert.equal((await inbox(world.beto)).length, 1);

                assert.deepEqual(await sweep(), { found: 3, enqueued: 3, duplicates: 0, failed: 0 });
                assert.equal((await inbox(world.ana)).length, 1);
                const count = await app.call("GET", "/api/v1/notificaciones/no-leidas", world.ana);
                assert.equal(count.body.unreadCount, 1);
                const read = await app.call(
                    "PATCH",
                    `/api/v1/notificaciones/${String(mine[0].id)}/leida`,
                    world.ana,
                    {},
                );
                assert.equal(read.status, 200);
                assert.equal(
                    (await app.call("GET", "/api/v1/notificaciones/no-leidas", world.ana)).body.unreadCount,
                    0,
                );

                const summary = await app.call("GET", `/api/v1/cuentas/${visa.id}/resumen`, world.ana);
                assert.deepEqual([summary.body.nextCutOffDate, summary.body.daysUntilCutOff], ["2026-12-15", 2]);
                assert.equal((await app.call("GET", `/api/v1/cuentas/${ajena.id}/resumen`, world.ana)).status, 404);
                const betoRows = (await app.call("GET", CUTOFFS, world.beto)).body as unknown as Body[];
                assert.deepEqual(
                    betoRows.map((row) => row.accountId),
                    [ajena.id],
                );

                current = new Date("2027-02-26T18:00:00Z");
                const february = await app.call("GET", `${CUTOFFS}?dias=3`, world.ana);
                assert.deepEqual(
                    (february.body as unknown as Body[]).map((row) => [row.name, row.nextCutOffDate]),
                    [["Fin de mes", "2027-02-28"]],
                );
                assert.equal((await sweep()).found, 1);
                const after = await inbox(world.ana);
                assert.deepEqual(after.map((row) => row.cutOffDate).sort(), ["2026-12-15", "2027-02-28"]);

                assert.equal((await app.call("GET", `${CUTOFFS}?dias=-1`, world.ana)).status, 400);
                assert.equal((await app.call("GET", `${CUTOFFS}?x=1`, world.ana)).status, 400);
                assert.equal((await app.call("POST", CUTOFFS, world.ana, {})).status, 405);
                assert.equal((await app.call("GET", CUTOFFS)).status, 401);
            } finally {
                await worker.stop();
                await queue.close();
            }
        },
        { now: () => current },
    );
});
