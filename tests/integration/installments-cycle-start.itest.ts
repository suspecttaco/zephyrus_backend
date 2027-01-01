import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { INSTALLMENT_CHARGE_JOB } from "../../src/application/installment-charge-job.js";
import { GetStatementCycleView } from "../../src/application/use-cases/get-statement-cycle-view.js";
import { ChargeInstallment } from "../../src/application/use-cases/installment-purchases/charge-installment.js";
import { createInstallmentChargeHandler } from "../../src/application/use-cases/installment-purchases/process-installment-charge.js";
import { ScheduleInstallmentCharges } from "../../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import type { CivilDate } from "../../src/domain/civil-date.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { AccountType, PurchaseCycle } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../../src/infrastructure/queue/memory-job-queue.js";
import { connectTestDataSource } from "./postgres-test-support.js";

const NAME = "InstallmentsCycleStart1793788680000";
const NOW = new Date("2026-12-10T18:00:00Z");

let previous: DataSource;
let current: DataSource;

before(async () => {
    const position = migrations.findIndex((migration) => new migration().name === NAME);
    previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position) });
    await migrateToLatest(previous);
    // Las lecturas posteriores usan el esquema de entidades vigente, así que se migra hasta la última.
    current = await connectTestDataSource();
});

after(async () => {
    await current.destroy();
    await previous.destroy();
});

const civil = (iso: string): CivilDate => {
    const [year, month, day] = iso.split("-").map(Number);
    return { year, month, day };
};

interface OldPlan {
    cut: number;
    cycle?: PurchaseCycle;
    next: string | null;
    charges: string[];
    cancelled?: boolean;
}

// Datos tal como los dejaba la regla anterior: los cargos fechados el dia del corte y la fecha siguiente apuntando a el.
async function seedOld(userId: string, plan: OldPlan) {
    const repos = createPostgresRepositories(previous);
    const account = Account.create({
        id: randomUUID(),
        userId,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: plan.cut,
        cutOffDayPurchaseCycle: plan.cycle ?? PurchaseCycle.NEXT,
    });
    const paid = plan.charges.length;
    if (!plan.cancelled) account.reserveCredit(Money.fromCents((6 - paid) * 1_000));
    await repos.accountRepository.save(account);
    const purchase = InstallmentPurchase.restore({
        id: randomUUID(),
        accountId: account.id,
        description: "Laptop",
        totalAmount: Money.fromCents(6_000),
        totalInstallments: 6,
        paidInstallments: paid,
        advancedInstallments: 0,
        monthlyPayment: Money.fromCents(1_000),
        active: !plan.cancelled,
        chargeDay: plan.cut,
        nextChargeDate: plan.next === null ? null : civil(plan.next),
        startDate: new Date("2026-09-20T18:00:00Z"),
        createdAt: new Date("2026-09-20T18:00:00Z"),
    });
    await previous.query(
        `INSERT INTO installment_purchases (id, account_id, description, total_amount_cents, total_installments,
             paid_installments, advanced_installments, monthly_payment_cents, active, charge_day, next_charge_date,
             start_date, created_at)
         VALUES ($1, $2, 'Laptop', 6000, 6, $3, 0, 1000, $4, $5, $6, $7, $7)`,
        [purchase.id, account.id, paid, !plan.cancelled, plan.cut, plan.next, "2026-09-20T18:00:00Z"],
    );
    for (const [index, date] of plan.charges.entries()) {
        await previous.query(
            `INSERT INTO movements (id, account_id, type, amount_cents, description, date, created_at,
                 installment_purchase_id, installment_number, es_prestamo_efectivo)
             VALUES ($1, $2, 'EXPENSE', 1000, 'Cargo', $3, $3, $4, $5, false)`,
            [randomUUID(), account.id, date, purchase.id, index + 1],
        );
    }
    return { account, purchase };
}

async function nextDates(ids: string[]): Promise<(string | null)[]> {
    const rows = await previous.query<{ id: string; next: string | null }[]>(
        `SELECT id, to_char(next_charge_date, 'YYYY-MM-DD') AS next FROM installment_purchases`,
    );
    return ids.map((id) => rows.find((row) => row.id === id)?.next ?? null);
}

const columns = async (): Promise<string[]> =>
    (
        await previous.query<{ column_name: string }[]>(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'movements'`,
        )
    ).map((row) => row.column_name);

void test("R8, R9: la migración recoloca las fechas, el barrido carga una sola vez, los ciclos cerrados no cambian y baja", async () => {
    // El repositorio de usuarios escribe columnas posteriores a este esquema: la fila se siembra a mano.
    const userId = randomUUID();
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES ($1, 'ana@example.test', 'opaque-hash', 'Ana', 'MEMBER', now())`,
        [userId],
    );
    const seeded = {
        next: await seedOld(userId, { cut: 15, next: "2026-12-15", charges: ["2026-11-15T06:00:00Z"] }),
        closing: await seedOld(userId, {
            cut: 15,
            cycle: PurchaseCycle.CLOSING,
            next: "2026-12-15",
            charges: ["2026-11-15T06:00:00Z"],
        }),
        lastDay: await seedOld(userId, { cut: 31, next: "2026-12-31", charges: ["2026-11-30T06:00:00Z"] }),
        byHand: await seedOld(userId, {
            cut: 15,
            next: "2027-01-15",
            charges: ["2026-11-15T06:00:00Z", "2026-12-01T18:00:00Z"],
        }),
        overdue: await seedOld(userId, { cut: 15, next: "2026-11-15", charges: ["2026-10-15T06:00:00Z"] }),
        cancelled: await seedOld(userId, { cut: 15, next: null, charges: ["2026-11-15T06:00:00Z"], cancelled: true }),
    };
    const order = Object.values(seeded).map((entry) => entry.purchase.id);

    await migrateToLatest(current);
    assert.deepEqual(await nextDates(order), [
        "2026-11-15",
        "2026-11-16",
        "2026-11-30",
        "2026-12-15",
        "2026-10-15",
        null,
    ]);
    const [marked] = await current.query<{ total: string; marked: string }[]>(
        `SELECT count(*) AS total, count(*) FILTER (WHERE billed_at_cut_off) AS marked FROM movements`,
    );
    assert.deepEqual([marked.total, marked.marked], ["7", "7"]);

    const migrated = createPostgresRepositories(current);
    const view = new GetStatementCycleView(
        migrated.accountRepository,
        migrated.movementRepository,
        migrated.installmentPurchaseRepository,
        migrated.recurringPaymentRepository,
        migrated.personalDebtRepository,
        () => NOW,
    );
    const closed: [string, string, number][] = [
        [seeded.next.account.id, "2026-11-15", 1_000],
        [seeded.closing.account.id, "2026-11-15", 1_000],
        [seeded.lastDay.account.id, "2026-11-30", 1_000],
        [seeded.byHand.account.id, "2026-11-15", 1_000],
        [seeded.overdue.account.id, "2026-10-15", 1_000],
        [seeded.cancelled.account.id, "2026-11-15", 1_000],
    ];
    const closedTotals = () =>
        Promise.all(
            closed.map(async ([accountId, cutOff]) => {
                const result = await view.execute({
                    context: { ownerUserId: userId },
                    accountId,
                    cutOffDate: civil(cutOff),
                    page: 1,
                    limit: 50,
                });
                return result.totals.chargesInCents;
            }),
        );
    const expected = closed.map(([, , total]) => total);
    assert.deepEqual(await closedTotals(), expected);

    const queue = new InMemoryJobQueue({
        policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 },
        maxPayloadBytes: 65_536,
    });
    const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
    const charge = new ChargeInstallment(
        migrated.installmentPurchaseRepository,
        migrated.movementRepository,
        migrated.accountRepository,
        migrated.unitOfWork,
    );
    worker.register(INSTALLMENT_CHARGE_JOB, createInstallmentChargeHandler({ charge, now: () => NOW }));
    await worker.start();
    const scheduler = new ScheduleInstallmentCharges(
        migrated.installmentPurchaseRepository,
        migrated.accountRepository,
        queue,
        { batch: 200, enqueueTimeoutMs: 500 },
    );
    try {
        assert.equal((await scheduler.execute({ now: NOW })).enqueued, 4);
        await worker.drain();
        assert.equal((await scheduler.execute({ now: NOW })).found, 0);
        await worker.drain();
    } finally {
        await worker.stop();
        await queue.close();
    }

    const paid: number[] = [];
    for (const id of order) {
        paid.push((await migrated.installmentPurchaseRepository.findById(id))?.paidInstallments ?? -1);
    }
    assert.deepEqual(paid, [2, 2, 2, 2, 3, 1]);
    const overdue = (await migrated.movementRepository.findByAccount(seeded.overdue.account.id))
        .filter((movement) => !movement.billedAtCutOff)
        .map((movement) => movement.date.toISOString())
        .sort();
    assert.deepEqual(overdue, ["2026-10-15T18:00:00.000Z", "2026-11-15T18:00:00.000Z"]);
    assert.deepEqual(await closedTotals(), expected);
    assert.equal((await nextDates(order))[0], "2026-12-15");

    assert.equal(await revertLastMigration(current), "ReleaseNoteNotifications1793789400000");
    assert.equal(await revertLastMigration(current), "LoadReleaseNotesHistory1793789340000");
    assert.equal(await revertLastMigration(current), "CreateReleaseNotes1793789280000");
    assert.equal(await revertLastMigration(current), "InstallmentPurchaseEdit1793789220000");
    assert.equal(await revertLastMigration(current), "EditableCategories1793789160000");
    assert.equal(await revertLastMigration(current), "PaymentReminders1793789100000");
    assert.equal(await revertLastMigration(current), "CreateHouseholdInvitations1793789040000");
    assert.equal(await revertLastMigration(current), "AccountSupport1793788980000");
    assert.equal(await revertLastMigration(current), "CreateUserFeedback1793788920000");
    assert.equal(await revertLastMigration(current), "SystemAdminRole1793788860000");

    assert.equal(await revertLastMigration(current), "GoogleSignIn1793788800000");
    assert.equal(await revertLastMigration(current), "InstallmentPostingDate1793788740000");
    assert.equal(await revertLastMigration(current), NAME);
    assert.deepEqual(await nextDates(order), [
        "2026-12-15",
        "2026-12-15",
        "2026-12-31",
        "2026-12-15",
        "2026-12-15",
        null,
    ]);
    assert.ok(!(await columns()).includes("billed_at_cut_off"));
});
