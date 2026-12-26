import { test } from "node:test";
import assert from "node:assert/strict";
import { INSTALLMENT_CHARGE_JOB } from "../src/application/installment-charge-job.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { createInstallmentChargeHandler } from "../src/application/use-cases/installment-purchases/process-installment-charge.js";
import { ScheduleInstallmentCharges } from "../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import type { Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

const ACCOUNTS = "/api/v1/cuentas";
const PURCHASES = "/api/v1/compras-plazos";
const PLAN = { totalAmountInCents: 3_000, totalInstallments: 10, monthlyPaymentInCents: 300 };

void test("R15: adelanto por monto de punta a punta con cargo automatico, count con abono, cancelar y ajeno", async () => {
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
            const detail = async (id: string) => (await app.call("GET", `${PURCHASES}/${id}`, world.ana)).body;
            const movements = async (id: string) =>
                (await app.call("GET", `${ACCOUNTS}/${id}/movimientos?limit=100`, world.ana)).body.data as Body[];
            const prepay = (purchase: string, who = world.ana, amountInCents = 2_300) =>
                app.call("POST", `${PURCHASES}/${purchase}/adelantar`, who, { amountInCents });
            try {
                const created = await app.call("POST", ACCOUNTS, world.ana, {
                    name: "Visa",
                    type: "CREDIT",
                    creditLimitInCents: 100_000,
                    cutOffDay: 15,
                });
                const id = String(created.body.id);
                const planned = await app.call("POST", PURCHASES, world.ana, {
                    accountId: id,
                    description: "Laptop",
                    ...PLAN,
                });
                assert.equal(planned.status, 201, JSON.stringify(planned.body));
                const purchase = String(planned.body.id);
                assert.equal((await card(id)).installmentReservedInCents, 2_700);

                const over = await prepay(purchase, world.ana, 2_701);
                assert.equal(over.status, 409);
                assert.deepEqual(await detail(purchase), planned.body);

                const foreign = await prepay(purchase, world.beto);
                assert.equal(foreign.status, 404);
                assert.deepEqual(await detail(purchase), planned.body);

                const reply = await prepay(purchase);
                assert.equal(reply.status, 200, JSON.stringify(reply.body));
                const advanced = reply.body.purchase as Body;
                assert.deepEqual(
                    [
                        advanced.advancedInstallments,
                        advanced.partialPaidInCents,
                        advanced.remainingInstallments,
                        advanced.remainingDebtInCents,
                        advanced.nextChargeAmountInCents,
                        advanced.nextChargeDate,
                    ],
                    [7, 200, 2, 400, 300, "2026-12-15"],
                );
                const afterPrepay = await card(id);
                assert.deepEqual(
                    [
                        afterPrepay.balanceInCents,
                        afterPrepay.installmentReservedInCents,
                        afterPrepay.availableCreditInCents,
                    ],
                    [2_600, 400, 97_000],
                );

                const view = await summary(id);
                assert.deepEqual(
                    [view.installmentDebtInCents, view.totalDebtInCents, view.nextInstallmentsTotalInCents],
                    [400, 3_000, 300],
                );
                const [pending] = view.pendingInstallments as Body[];
                assert.deepEqual([pending.partialPaidInCents, pending.nextChargeAmountInCents], [200, 300]);
                const cutoffs = (await app.call("GET", "/api/v1/cuentas/cortes", world.ana)).body as unknown as Body[];
                assert.equal(cutoffs[0].installmentsDueAtCutOffInCents, 300);

                current = new Date("2026-12-16T18:00:00Z");
                assert.equal((await sweep()).enqueued, 1);
                assert.deepEqual(
                    [(await card(id)).balanceInCents, (await card(id)).installmentReservedInCents],
                    [2_900, 100],
                );
                const last = await detail(purchase);
                assert.deepEqual(
                    [last.remainingInstallments, last.nextChargeAmountInCents, last.nextChargeDate],
                    [1, 100, "2027-01-15"],
                );
                assert.equal((await summary(id)).nextInstallmentsTotalInCents, 100);

                current = new Date("2027-01-16T18:00:00Z");
                assert.equal((await sweep()).enqueued, 1);
                const settled = await detail(purchase);
                assert.deepEqual(
                    [settled.status, settled.partialPaidInCents, settled.remainingDebtInCents],
                    ["SETTLED", 0, 0],
                );
                const settledCard = await card(id);
                assert.deepEqual([settledCard.balanceInCents, settledCard.installmentReservedInCents], [3_000, 0]);
                const charges = (await movements(id)).filter((row) => row.description !== "Adelanto por monto: Laptop");
                assert.deepEqual(charges.map((row) => row.amountInCents).sort(), [100, 300, 300]);

                const second = await app.call("POST", PURCHASES, world.ana, {
                    accountId: id,
                    description: "TV",
                    ...PLAN,
                });
                const tv = String(second.body.id);
                assert.equal((await prepay(tv, world.ana, 250)).status, 200);
                const byCount = await app.call("POST", `${PURCHASES}/${tv}/adelantar`, world.ana, { count: 3 });
                assert.equal(byCount.status, 200);
                assert.equal((byCount.body.movement as Body).amountInCents, 650);
                assert.deepEqual(
                    [
                        (byCount.body.purchase as Body).partialPaidInCents,
                        (byCount.body.purchase as Body).remainingDebtInCents,
                    ],
                    [0, 1_800],
                );
                const report = (await app.call("GET", "/api/v1/reportes/mensual?mes=2027-01", world.ana)).body
                    .data as Body;
                const [reportCard] = report.cards as Body[];
                assert.equal(reportCard.installmentDebtInCents, 1_800);

                assert.equal((await prepay(tv, world.ana, 100)).status, 200);
                const cancelled = await app.call("POST", `${PURCHASES}/${tv}/cancelar`, world.ana, {});
                assert.equal(cancelled.status, 200);
                const refund = (await movements(id)).find((row) => row.type === "INCOME");
                assert.deepEqual([refund?.amountInCents, refund?.description], [1_300, "Reembolso: TV"]);
                const finalCard = await card(id);
                assert.deepEqual([finalCard.balanceInCents, finalCard.installmentReservedInCents], [3_000, 0]);
            } finally {
                await worker.stop();
                await queue.close();
            }
        },
        { now: () => current },
    );
});
