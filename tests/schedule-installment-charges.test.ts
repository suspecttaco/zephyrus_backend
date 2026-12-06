import { test } from "node:test";
import assert from "node:assert/strict";
import { INSTALLMENT_CHARGE_JOB, installmentChargeJobId } from "../src/application/installment-charge-job.js";
import { ScheduleInstallmentCharges } from "../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import { PayInstallment } from "../src/application/use-cases/pay-installment.js";
import type { IInstallmentPurchaseRepository } from "../src/domain/repositories/installment-purchase-repository.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { RecordingQueue, at, cutoffWorld } from "./support/card-cutoff-support.js";

const settings = (batch = 200) => ({ batch, enqueueTimeoutMs: 200 });

async function setup(batch = 200) {
    const world = await cutoffWorld();
    const queue = new RecordingQueue();
    const failures: string[] = [];
    const scheduler = new ScheduleInstallmentCharges(
        world.repos.installmentPurchaseRepository,
        world.repos.accountRepository,
        queue,
        settings(batch),
        (name) => {
            failures.push(name);
        },
    );
    const purchase = async (accountId: string, today: string, paid = 0) => {
        const [year, month, day] = today.split("-").map(Number);
        const created = InstallmentPurchase.create({
            id: crypto.randomUUID(),
            accountId,
            description: "TV",
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
            schedule: { chargeDay: 15, today: { year, month, day }, cycle: PurchaseCycle.NEXT },
        });
        for (let index = 0; index < paid; index += 1) created.chargeNext(15);
        await world.repos.installmentPurchaseRepository.save(created);
        return created;
    };
    return { ...world, queue, scheduler, failures, purchase };
}

void test("R7: encola las vencidas con payload y jobId deterministas y omite las futuras", async () => {
    const { card, queue, scheduler, purchase } = await setup();
    const account = await card(15);
    const due = await purchase(account.id, "2026-11-20");
    await purchase(account.id, "2026-12-20");
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.deepEqual(report, { found: 1, enqueued: 1, duplicates: 0, failed: 0 });
    assert.deepEqual(queue.recorded, [
        {
            name: INSTALLMENT_CHARGE_JOB,
            data: { purchaseId: due.id, installmentNumber: 1 },
            options: { jobId: installmentChargeJobId(due.id, 1, "2026-12-15") },
        },
    ]);
    assert.equal(queue.recorded[0].options.jobId, `charge-${due.id}-1-2026-12-15`);
});

void test("R7: el numero encolado es pagadas + 1 y no incluye canceladas ni liquidadas", async () => {
    const { card, queue, scheduler, purchase, repos } = await setup();
    const account = await card(15);
    const second = await purchase(account.id, "2026-09-01", 1);
    const cancelled = await purchase(account.id, "2026-09-01");
    cancelled.cancel();
    await repos.installmentPurchaseRepository.save(cancelled);
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.equal(report.found, 1);
    assert.deepEqual(queue.recorded[0].data, { purchaseId: second.id, installmentNumber: 2 });
});

void test("R7: repetir el barrido el mismo dia da duplicados y al dia siguiente un jobId nuevo", async () => {
    const { card, scheduler, purchase, queue } = await setup();
    const account = await card(15);
    await purchase(account.id, "2026-11-20");
    assert.equal((await scheduler.execute({ now: at("2026-12-15") })).enqueued, 1);
    assert.deepEqual(await scheduler.execute({ now: at("2026-12-15") }), {
        found: 1,
        enqueued: 0,
        duplicates: 1,
        failed: 0,
    });
    const next = await scheduler.execute({ now: at("2026-12-16") });
    assert.equal(next.found, 1);
    assert.equal(queue.recorded.length, 3);
});

void test("R7: recorre varios lotes con cursor sin repetir ni omitir", async () => {
    const { card, scheduler, purchase, queue } = await setup(2);
    const account = await card(15);
    const created = [];
    for (let index = 0; index < 5; index += 1) created.push(await purchase(account.id, "2026-11-20"));
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.deepEqual(report, { found: 5, enqueued: 5, duplicates: 0, failed: 0 });
    assert.deepEqual(queue.recorded.map((job) => job.data.purchaseId).sort(), created.map((item) => item.id).sort());
});

void test("R7: con la cola caida cuenta failed, avisa por cada una y no lanza", async () => {
    const { card, scheduler, purchase, queue, failures } = await setup();
    const account = await card(15);
    await purchase(account.id, "2026-11-20");
    await purchase(account.id, "2026-11-20");
    queue.down = true;
    assert.deepEqual(await scheduler.execute({ now: at("2026-12-15") }), {
        found: 2,
        enqueued: 0,
        duplicates: 0,
        failed: 2,
    });
    assert.equal(failures.length, 2);
});

void test("R7: shouldStop detiene el barrido antes de leer y entre compras", async () => {
    const { card, scheduler, purchase, queue } = await setup();
    const account = await card(15);
    await purchase(account.id, "2026-11-20");
    assert.equal((await scheduler.execute({ now: at("2026-12-15"), shouldStop: () => true })).found, 0);
    let calls = 0;
    const report = await scheduler.execute({ now: at("2026-12-15"), shouldStop: () => ++calls > 1 });
    assert.equal(report.found, 0);
    assert.equal(queue.recorded.length, 0);
});

void test("R7, R15: una compra activa sin calendario se inicializa en el primer corte posterior a hoy y no se cobra", async () => {
    const { card, scheduler, queue, repos } = await setup();
    const account = await card(15);
    const legacy = InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: account.id,
        description: "Previa",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    await repos.installmentPurchaseRepository.save(legacy);
    assert.equal(legacy.nextChargeDate, null);
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.deepEqual(report, { found: 0, enqueued: 0, duplicates: 0, failed: 0 });
    assert.equal(queue.recorded.length, 0);
    const stored = await repos.installmentPurchaseRepository.findById(legacy.id);
    assert.ok(stored);
    assert.deepEqual(stored.nextChargeDate, { year: 2027, month: 1, day: 15 });
    assert.equal(stored.paidInstallments, 0);
});

void test("R7, H1: inicializar una compra heredada no pisa un pagar confirmado entre el barrido y el guardado", async () => {
    const { card, repos, queue } = await setup();
    const account = await card(15);
    const legacy = InstallmentPurchase.create({
        id: crypto.randomUUID(),
        accountId: account.id,
        description: "Previa",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    account.reserveCredit(legacy.remainingDebt);
    await repos.accountRepository.save(account);
    await repos.installmentPurchaseRepository.save(legacy);
    const pay = new PayInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => at("2026-12-15"),
    );
    const purchases = repos.installmentPurchaseRepository;
    const racing: IInstallmentPurchaseRepository = Object.create(purchases, {
        findDueForCharge: {
            value: async (...args: Parameters<IInstallmentPurchaseRepository["findDueForCharge"]>) => {
                const found = await purchases.findDueForCharge(...args);
                await pay.execute({ purchaseId: legacy.id });
                return found;
            },
        },
    }) as IInstallmentPurchaseRepository;
    const scheduler = new ScheduleInstallmentCharges(
        racing,
        repos.accountRepository,
        queue,
        settings(),
        undefined,
        repos.unitOfWork,
    );
    await scheduler.execute({ now: at("2026-12-15") });
    const stored = await purchases.findById(legacy.id);
    assert.ok(stored);
    assert.equal(stored.paidInstallments, 1);
    assert.equal((await repos.movementRepository.findByAccount(account.id)).length, 1);
    assert.deepEqual(stored.nextChargeDate, { year: 2027, month: 1, day: 15 });
});
