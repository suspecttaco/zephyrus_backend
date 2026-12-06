import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CARD_CUTOFF_JOB } from "../src/application/card-cutoff-job.js";
import { createCardCutoffReminderHandler } from "../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { ScheduleCardCutoffReminders } from "../src/application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;
const SMOKE_TIMEOUT_MS = 120_000;

// El hijo se mata siempre en finally y la espera tiene plazo: un smoke colgado no deja un proceso huérfano.
async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
        env: { ...process.env, HOST: url.hostname, PORT: url.port },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const code = await Promise.race([
            new Promise<number | null>((resolve, reject) => {
                child.once("error", reject);
                child.once("close", resolve);
            }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`el smoke oficial superó ${String(SMOKE_TIMEOUT_MS)} ms`));
                }, SMOKE_TIMEOUT_MS);
            }),
        ]);
        return { code, lines: output.join("").split("\n") };
    } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
            const closed = new Promise<void>((resolve) =>
                child.once("close", () => {
                    resolve();
                }),
            );
            child.kill("SIGKILL");
            await closed;
        }
    }
}

const CUTOFFS = "/api/v1/cuentas/cortes";
const ACCOUNTS = "/api/v1/accounts";

void test("R15: dias para pagar de punta a punta sobre el servidor real en memoria con reloj inyectado", async () => {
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
                    accounts: app.repos.accountRepository,
                    purchases: app.repos.installmentPurchaseRepository,
                    notifications: app.repos.notificationRepository,
                    now: () => current,
                }),
            );
            await worker.start();
            const scheduler = new ScheduleCardCutoffReminders(app.repos.accountRepository, queue, {
                leadDays: 3,
                batch: 200,
                enqueueTimeoutMs: 500,
            });
            const sweep = async () => {
                await scheduler.execute({ now: current });
                await worker.drain();
            };
            const payment = async (id: string): Promise<unknown[]> => {
                const cut = ((await app.call("GET", CUTOFFS, world.ana)).body as unknown as Body[]).find(
                    (row) => row.accountId === id,
                );
                assert.ok(cut);
                const summary = (await app.call("GET", `/api/v1/cuentas/${id}/resumen`, world.ana)).body;
                assert.deepEqual(
                    [
                        summary.paymentDueDays,
                        summary.nextPaymentDueDate,
                        summary.currentPaymentDueDate,
                        summary.daysUntilPaymentDue,
                    ],
                    [cut.paymentDueDays, cut.nextPaymentDueDate, cut.currentPaymentDueDate, cut.daysUntilPaymentDue],
                );
                return [cut.paymentDueDays, cut.nextPaymentDueDate, cut.currentPaymentDueDate, cut.daysUntilPaymentDue];
            };
            try {
                const created = await app.call("POST", ACCOUNTS, world.ana, {
                    name: "Visa",
                    type: "CREDIT",
                    creditLimitInCents: 500_000,
                    cutOffDay: 15,
                    paymentDueDays: 20,
                });
                assert.equal(created.status, 201, JSON.stringify(created.body));
                assert.equal(created.body.paymentDueDays, 20);
                const id = String(created.body.id);
                const bare = await app.call("POST", ACCOUNTS, world.ana, {
                    name: "Sin plazo",
                    type: "CREDIT",
                    creditLimitInCents: 500_000,
                    cutOffDay: 20,
                });
                assert.equal(bare.body.paymentDueDays, null);

                const debit = await app.call("POST", ACCOUNTS, world.ana, {
                    name: "Nomina",
                    type: "DEBIT",
                    cutOffDay: 5,
                    paymentDueDays: 5,
                });
                assert.equal(debit.status, 400);
                const noCut = await app.call("POST", ACCOUNTS, world.ana, {
                    name: "Sin corte",
                    type: "CREDIT",
                    creditLimitInCents: 500_000,
                    paymentDueDays: 5,
                });
                assert.equal(noCut.status, 400);
                for (const bad of [0, 29, 1.5, "7"]) {
                    const reply = await app.call("POST", ACCOUNTS, world.ana, {
                        name: "X",
                        type: "CREDIT",
                        creditLimitInCents: 100,
                        cutOffDay: 1,
                        paymentDueDays: bad,
                    });
                    assert.equal(reply.status, 400, String(bad));
                }

                assert.deepEqual(await payment(id), [20, "2027-01-04", null, null]);
                const spend = await app.call("POST", `${ACCOUNTS}/${id}/movements`, world.ana, {
                    type: "EXPENSE",
                    amountInCents: 125_000,
                    category: "GROCERIES",
                    description: "compra",
                });
                assert.equal(spend.status, 201);
                await sweep();
                const inbox = (await app.call("GET", "/api/v1/notificaciones?tipo=CARD_CUTOFF_REMINDER", world.ana))
                    .body.data as Body[];
                assert.equal(inbox.length, 1);
                assert.equal(
                    inbox[0].message,
                    "Tu tarjeta Visa corta el 15/12/2026 (en 2 días). Después del corte tendrás 20 días para pagar, hasta el 04/01/2027. Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
                );
                assert.deepEqual(Object.keys(inbox[0]).includes("paymentDueDate"), false);

                current = new Date("2026-12-16T18:00:00Z");
                assert.deepEqual(await payment(id), [20, "2027-02-04", "2027-01-04", 19]);
                current = new Date("2027-01-04T18:00:00Z");
                assert.deepEqual(await payment(id), [20, "2027-02-04", "2027-01-04", 0]);
                current = new Date("2027-01-05T18:00:00Z");
                assert.deepEqual(await payment(id), [20, "2027-02-04", null, null]);

                current = new Date("2026-12-16T18:00:00Z");
                const base = { name: "Visa", creditLimitInCents: 500_000, cutOffDay: 15 };
                assert.equal(
                    (await app.call("PUT", `${ACCOUNTS}/${id}`, world.ana, { ...base, paymentDueDays: 10 })).status,
                    200,
                );
                assert.deepEqual(await payment(id), [10, "2027-01-25", "2026-12-25", 9]);
                assert.equal(
                    (await app.call("PUT", `${ACCOUNTS}/${id}`, world.ana, { name: "Visa", cutOffDay: null })).status,
                    409,
                );
                assert.equal(
                    (await app.call("PUT", `${ACCOUNTS}/${id}`, world.ana, { ...base, paymentDueDays: 29 })).status,
                    400,
                );
                assert.equal(
                    (await app.call("PUT", `${ACCOUNTS}/${id}`, world.ana, { ...base, paymentDueDays: null })).status,
                    200,
                );
                assert.deepEqual(await payment(id), [null, null, null, null]);

                assert.equal(
                    (await app.call("PUT", `${ACCOUNTS}/${id}`, world.beto, { ...base, paymentDueDays: 3 })).status,
                    404,
                );
                assert.equal((await app.call("GET", `/api/v1/cuentas/${id}/resumen`, world.beto)).status, 404);
                assert.deepEqual((await app.call("GET", CUTOFFS, world.beto)).body, []);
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

void test("R15: el smoke oficial e5.2 sigue sin fallos con los dias para pagar montados", { skip }, async () => {
    const app = await startEntitiesApp();
    try {
        const { code, lines } = await runOfficialSmoke(app.baseURL, "e5.2");
        assert.deepEqual(
            lines.filter((line) => line.includes("[✗ FALLO]")),
            [],
            lines.join("\n"),
        );
        assert.equal(code, 0);
    } finally {
        await app.close();
    }
});
