import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { AuditLogSink } from "../../src/application/audit-log-sink.js";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import { createChargeInstallment } from "../../src/application/installment-charge-wiring.js";
import { AdvanceInstallments } from "../../src/application/use-cases/advance-installments.js";
import { CancelInstallmentPurchase } from "../../src/application/use-cases/cancel-installment-purchase.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { AccountType, PurchaseCycle } from "../../src/domain/enums.js";
import { InvalidInstallmentPurchaseError } from "../../src/domain/errors.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

type Repos = ReturnType<typeof createPostgresRepositories>;

async function world() {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(repos.auditLogRepository)],
    });
    const now = (): Date => new Date("2026-12-10T18:00:00Z");
    return {
        repos,
        advance: new AdvanceInstallments(
            repos.installmentPurchaseRepository,
            repos.movementRepository,
            repos.accountRepository,
            repos.unitOfWork,
            recorder,
            now,
        ),
        cancel: new CancelInstallmentPurchase(
            repos.installmentPurchaseRepository,
            repos.movementRepository,
            repos.accountRepository,
            repos.unitOfWork,
            recorder,
            now,
        ),
        charge: createChargeInstallment({
            zones: fixedTimeZoneResolver(),
            purchases: repos.installmentPurchaseRepository,
            movements: repos.movementRepository,
            accounts: repos.accountRepository,
            events: repos.eventRepository,
            auditLogs: repos.auditLogRepository,
            unitOfWork: repos.unitOfWork,
        }),
    };
}

async function seed(repos: Repos, installments = 10, monthly = 300) {
    const card = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
    });
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: monthly * installments,
        totalInstallments: installments,
        monthlyPaymentInCents: monthly,
        schedule: { chargeDay: 15, today: { year: 2026, month: 12, day: 1 }, cycle: PurchaseCycle.NEXT },
    });
    card.reserveCredit(purchase.remainingDebt);
    await repos.accountRepository.save(card);
    await repos.installmentPurchaseRepository.save(purchase);
    return { card, purchase };
}

async function stored(accountId: string) {
    const [account] = await dataSource.query<{ balance: string; reserved: string }[]>(
        `SELECT balance_cents AS balance, installment_reserved_cents AS reserved FROM accounts WHERE id = $1`,
        [accountId],
    );
    const [debt] = await dataSource.query<{ debt: string; partial: string }[]>(
        `SELECT COALESCE(SUM(monthly_payment_cents * (total_installments - paid_installments - advanced_installments) - partial_paid_cents), 0) AS debt,
                COALESCE(MAX(partial_paid_cents), 0) AS partial
         FROM installment_purchases WHERE account_id = $1 AND active`,
        [accountId],
    );
    return {
        balance: Number(account.balance),
        reserved: Number(account.reserved),
        debt: Number(debt.debt),
        partial: Number(debt.partial),
    };
}

void test("R12: el adelanto por monto persiste el abono, mueve reserva a saldo y deja el evento ampliado", async () => {
    const { repos, advance } = await world();
    const { card, purchase } = await seed(repos);
    const movement = await advance.execute({ purchaseId: purchase.id, amountInCents: 2_600 });
    assert.equal(movement.amount.amountInCents, 2_600);
    assert.deepEqual(await stored(card.id), { balance: 2_600, reserved: 400, debt: 400, partial: 200 });
    const saved = await repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([saved?.advancedInstallments, saved?.partialPaidInCents], [8, 200]);
    const [event] = await dataSource.query<{ payload: Record<string, unknown> }[]>(
        `SELECT payload FROM eventos_dominio WHERE tipo = 'installment_purchase.advanced'`,
    );
    assert.deepEqual(event.payload, { accountId: card.id, count: 8, amountInCents: 2_600, partialPaidInCents: 200 });
    await assert.rejects(
        advance.execute({ purchaseId: purchase.id, amountInCents: 101 }),
        InvalidInstallmentPurchaseError,
    );
    assert.deepEqual(await stored(card.id), { balance: 2_600, reserved: 400, debt: 400, partial: 200 });
});

void test("R5, R6: el cargo de la ultima mensualidad con abono es de 100 y liquida la compra", async () => {
    const { repos, advance, charge } = await world();
    const { card, purchase } = await seed(repos);
    await advance.execute({ purchaseId: purchase.id, amountInCents: 2_600 });
    const result = await charge.execute({
        purchaseId: purchase.id,
        installmentNumber: 1,
        now: new Date("2027-01-16T18:00:00Z"),
    });
    assert.deepEqual(result, { charged: 2 });
    const rows = await dataSource.query<{ installment_number: number; amount_cents: string }[]>(
        `SELECT installment_number, amount_cents FROM movements WHERE account_id = $1 AND installment_number IS NOT NULL ORDER BY installment_number`,
        [card.id],
    );
    assert.deepEqual(
        rows.map((row) => [row.installment_number, Number(row.amount_cents)]),
        [
            [1, 300],
            [2, 100],
        ],
    );
    assert.deepEqual(await stored(card.id), { balance: 3_000, reserved: 0, debt: 0, partial: 0 });
    const settled = await repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([settled?.status, settled?.partialPaidInCents], ["SETTLED", 0]);
});

void test("R8: cancelar con abono reembolsa lo cargado y libera la deuda restante", async () => {
    const { repos, advance, cancel } = await world();
    const { card, purchase } = await seed(repos);
    await advance.execute({ purchaseId: purchase.id, amountInCents: 250 });
    await cancel.execute({ purchaseId: purchase.id, context: { ownerUserId: DEMO_USER_ID } });
    assert.deepEqual(await stored(card.id), { balance: 0, reserved: 0, debt: 0, partial: 0 });
    const [refund] = await dataSource.query<{ amount_cents: string }[]>(
        `SELECT amount_cents FROM movements WHERE account_id = $1 AND type = 'INCOME'`,
        [card.id],
    );
    assert.equal(Number(refund.amount_cents), 250);
});

void test("R7, R13: tras adelantos por monto simultaneos la reserva es la deuda y la suma no excede el maximo", async () => {
    const { repos, advance } = await world();
    const { card, purchase } = await seed(repos, 6, 10_000);
    const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => advance.execute({ purchaseId: purchase.id, amountInCents: 25_000 })),
    );
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
    for (const result of results) {
        if (result.status === "rejected") assert.ok(result.reason instanceof InvalidInstallmentPurchaseError);
    }
    const state = await stored(card.id);
    assert.deepEqual([state.reserved, state.debt, state.balance], [10_000, 10_000, 50_000]);
});

void test("R7: la integridad reserva = deuda se conserva tras una secuencia pseudoaleatoria de operaciones", async () => {
    const { repos, advance, charge } = await world();
    const { card, purchase } = await seed(repos, 12, 700);
    let seedValue = 46;
    const random = (): number => {
        seedValue = (seedValue * 1_664_525 + 1_013_904_223) % 4_294_967_296;
        return seedValue / 4_294_967_296;
    };
    let clock = new Date("2026-12-16T18:00:00Z");
    for (let step = 0; step < 25; step += 1) {
        const current = await repos.installmentPurchaseRepository.findById(purchase.id);
        assert.ok(current);
        if (!current.isActive) break;
        const roll = random();
        if (roll < 0.6 && current.maxPrepayable.amountInCents > 0) {
            const amount = 1 + Math.floor(random() * current.maxPrepayable.amountInCents);
            await advance.execute({ purchaseId: purchase.id, amountInCents: amount });
        } else if (roll < 0.85) {
            clock = new Date(clock.getTime() + 31 * 86_400_000);
            await charge.execute({
                purchaseId: purchase.id,
                installmentNumber: current.paidInstallments + 1,
                now: clock,
            });
        } else {
            await advance.execute({ purchaseId: purchase.id, count: 1 });
        }
        const state = await stored(card.id);
        assert.equal(state.reserved, state.debt, `paso ${String(step)}`);
        assert.ok(state.partial >= 0 && state.partial < 700);
    }
});
