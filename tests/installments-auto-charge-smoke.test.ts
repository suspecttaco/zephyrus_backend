import { test } from "node:test";
import assert from "node:assert/strict";
import { INSTALLMENT_CHARGE_JOB } from "../src/application/installment-charge-job.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { createInstallmentChargeHandler } from "../src/application/use-cases/installment-purchases/process-installment-charge.js";
import { ScheduleInstallmentCharges } from "../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import type { Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

const ACCOUNTS = "/api/v1/accounts";
const PURCHASES = "/api/v1/compras-plazos";

void test("R22: compra a meses con cargo al registrar y automatico, sin pago manual, y cancelar con reembolso, de punta a punta", async () => {
    let current = new Date("2026-12-10T18:00:00Z");
    await withInstallmentWorld(
        async (world, app) => {
            const queue = new InMemoryJobQueue({
                policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 },
                maxPayloadBytes: 65_536,
            });
            const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
            const { accountRepository, movementRepository, installmentPurchaseRepository, unitOfWork } = app.repos;
            const charge = new ChargeInstallment(
                installmentPurchaseRepository,
                movementRepository,
                accountRepository,
                unitOfWork,
            );
            worker.register(INSTALLMENT_CHARGE_JOB, createInstallmentChargeHandler({ charge, now: () => current }));
            await worker.start();
            const scheduler = new ScheduleInstallmentCharges(installmentPurchaseRepository, accountRepository, queue, {
                batch: 200,
                enqueueTimeoutMs: 500,
            });
            const sweep = async () => {
                const report = await scheduler.execute({ now: current });
                await worker.drain();
                return report;
            };
            const card = async (id: string) => (await app.call("GET", `${ACCOUNTS}/${id}`, world.ana)).body;
            const summary = async (id: string) =>
                (await app.call("GET", `/api/v1/cuentas/${id}/resumen`, world.ana)).body;
            const movements = async (id: string) =>
                (await app.call("GET", `${ACCOUNTS}/${id}/movements`, world.ana)).body.data as Body[];
            try {
                const created = await app.call("POST", ACCOUNTS, world.ana, {
                    name: "Visa",
                    type: "CREDIT",
                    creditLimitInCents: 100_000,
                    cutOffDay: 15,
                });
                assert.equal(created.status, 201, JSON.stringify(created.body));
                assert.equal(created.body.cutOffDayPurchaseCycle, "NEXT");
                const id = String(created.body.id);
                const planned = await app.call("POST", PURCHASES, world.ana, {
                    accountId: id,
                    description: "Laptop",
                    totalAmountInCents: 6_000,
                    totalInstallments: 6,
                    monthlyPaymentInCents: 1_000,
                });
                assert.equal(planned.status, 201, JSON.stringify(planned.body));
                assert.equal(planned.body.nextChargeDate, "2026-12-15");
                const purchase = String(planned.body.id);
                assert.deepEqual(
                    [(await card(id)).balanceInCents, (await card(id)).installmentReservedInCents],
                    [1_000, 5_000],
                );
                assert.equal((await card(id)).availableCreditInCents, 94_000);
                assert.equal((await movements(id)).length, 1);
                assert.equal((await summary(id)).nextInstallmentsTotalInCents, 1_000);

                assert.deepEqual(await sweep(), { found: 0, enqueued: 0, duplicates: 0, failed: 0 });
                current = new Date("2026-12-16T18:00:00Z");
                assert.equal((await sweep()).enqueued, 1);
                assert.deepEqual(
                    [(await card(id)).balanceInCents, (await card(id)).installmentReservedInCents],
                    [2_000, 4_000],
                );
                assert.equal((await card(id)).availableCreditInCents, 94_000);
                const charges = await movements(id);
                assert.equal(charges.length, 2);
                const second = charges.find((row) => row.description === "Cargo de mensualidad 2/6: Laptop");
                assert.equal(second?.date, "2026-12-15T18:00:00.000Z");
                assert.equal((await sweep()).found, 0);
                assert.equal((await movements(id)).length, 2);

                assert.equal(
                    (await app.call("POST", `${PURCHASES}/${purchase}/pagar`, world.ana, {})).status,
                    409,
                    "la mensualidad no se paga a mano",
                );
                assert.deepEqual(
                    [(await card(id)).balanceInCents, (await card(id)).installmentReservedInCents],
                    [2_000, 4_000],
                );

                current = new Date("2027-01-16T18:00:00Z");
                assert.equal((await sweep()).enqueued, 1);
                current = new Date("2027-02-16T18:00:00Z");
                assert.equal((await sweep()).enqueued, 1);
                const detail = (await app.call("GET", `${PURCHASES}/${purchase}`, world.ana)).body;
                assert.deepEqual([detail.paidInstallments, detail.nextChargeDate], [4, "2027-03-15"]);
                assert.equal((await card(id)).balanceInCents, 4_000);

                const advanced = await app.call("POST", `${PURCHASES}/${purchase}/adelantar`, world.ana, { count: 1 });
                assert.equal(advanced.status, 200);
                assert.equal((await card(id)).installmentReservedInCents, 1_000);
                assert.equal((await app.call("POST", `${PURCHASES}/${purchase}/pagar`, world.beto, {})).status, 404);

                const cancelled = await app.call("POST", `${PURCHASES}/${purchase}/cancelar`, world.ana, {});
                assert.equal(cancelled.status, 200);
                assert.deepEqual(
                    [cancelled.body.status, cancelled.body.active, cancelled.body.nextChargeDate],
                    ["CANCELLED", false, null],
                );
                const after = await card(id);
                assert.deepEqual(
                    [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
                    [0, 0, 100_000],
                );
                const rows = await movements(id);
                assert.equal(rows.length, 6);
                const refund = rows.find((row) => row.type === "INCOME");
                assert.ok(refund);
                assert.deepEqual([refund.amountInCents, refund.description], [5_000, "Reembolso: Laptop"]);
                assert.equal((await sweep()).found, 0);
                assert.equal((await movements(id)).length, 6);
            } finally {
                await worker.stop();
                await queue.close();
            }
        },
        { now: () => current },
    );
});
