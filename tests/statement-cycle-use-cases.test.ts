import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetStatementCycleView } from "../src/application/use-cases/get-statement-cycle-view.js";
import { civilToIso, type CivilDate } from "../src/domain/civil-date.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementType, PurchaseCycle } from "../src/domain/enums.js";
import { BusinessConflictError, FieldValidationError, NotFoundError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories, type MemoryRepositories } from "./helpers.js";
import { counting } from "./support/counting-repositories.js";
import { demoContext } from "./support/demo-context.js";
import {
    CYCLE_NOW,
    seedCard,
    seedDebit,
    seedInstallments,
    seedMovement,
    seedRecurring,
} from "./support/statement-cycle-world.js";

const OWNER = demoContext().ownerUserId;
const day = (year: number, month: number, dayOfMonth: number): CivilDate => ({ year, month, day: dayOfMonth });

function viewOf(repos: MemoryRepositories) {
    return new GetStatementCycleView(
        repos.accountRepository,
        repos.movementRepository,
        repos.installmentPurchaseRepository,
        repos.recurringPaymentRepository,
        repos.personalDebtRepository,
        () => CYCLE_NOW,
    );
}

const run = (
    repos: MemoryRepositories,
    accountId: string,
    cutOffDate?: CivilDate,
    paging: { page?: number; limit?: number } = {},
) =>
    viewOf(repos).execute({
        context: demoContext(),
        accountId,
        cutOffDate,
        page: paging.page ?? 1,
        limit: paging.limit ?? 50,
    });

const dates = (view: Awaited<ReturnType<typeof run>>) => view.projected.map((item) => civilToIso(item.date));

void test("R8 R11: sin cutOffDate devuelve el ciclo actual con vecinos y estado", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const current = await run(repos, card.id);
    assert.equal(civilToIso(current.cycle.cutOffDate), "2026-12-15");
    assert.equal(civilToIso(current.cycle.start), "2026-11-15");
    assert.equal(civilToIso(current.cycle.end), "2026-12-14");
    assert.equal(civilToIso(current.cycle.paymentDueDate ?? day(1, 1, 1)), "2027-01-04");
    assert.equal(current.cycle.status, "CURRENT");
    assert.equal(civilToIso(current.previous ?? day(1, 1, 1)), "2026-11-15");
    assert.equal(civilToIso(current.next ?? day(1, 1, 1)), "2027-01-15");
    assert.equal((await run(repos, card.id, day(2026, 11, 15))).cycle.status, "CLOSED");
    assert.equal((await run(repos, card.id, day(2027, 1, 15))).cycle.status, "FUTURE");
});

void test("R8: con CLOSING el ciclo cubre (corte anterior, corte] y sin paymentDueDays no hay fecha limite", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER, { cycle: PurchaseCycle.CLOSING, paymentDueDays: null });
    const view = await run(repos, card.id);
    assert.equal(civilToIso(view.cycle.start), "2026-11-16");
    assert.equal(civilToIso(view.cycle.end), "2026-12-15");
    assert.equal(view.cycle.paymentDueDate, null);
    await seedMovement(repos, { accountId: card.id, date: "2026-12-15T18:00:00.000Z" });
    await seedMovement(repos, { accountId: card.id, date: "2026-12-16T18:00:00.000Z" });
    await seedMovement(repos, { accountId: card.id, date: "2026-11-15T18:00:00.000Z" });
    assert.equal((await run(repos, card.id)).total, 1);
});

void test("R9: un movimiento real cuenta al ciclo de su fecha efectiva y las orillas respetan NEXT", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const inside = [
        await seedMovement(repos, { accountId: card.id, date: "2026-11-15T18:00:00.000Z" }),
        await seedMovement(repos, { accountId: card.id, date: "2026-12-14T18:00:00.000Z" }),
        await seedMovement(repos, {
            accountId: card.id,
            date: "2026-11-10T18:00:00.000Z",
            postedDate: day(2026, 11, 16),
        }),
    ];
    await seedMovement(repos, { accountId: card.id, date: "2026-11-14T18:00:00.000Z" });
    await seedMovement(repos, { accountId: card.id, date: "2026-12-15T18:00:00.000Z" });
    await seedMovement(repos, {
        accountId: card.id,
        date: "2026-12-10T18:00:00.000Z",
        postedDate: day(2026, 12, 15),
    });
    const view = await run(repos, card.id);
    assert.deepEqual(view.items.map((entry) => entry.movement.id).sort(), inside.map((m) => m.id).sort());
    assert.equal(view.total, 3);
});

void test("R2 R10: en dia de corte la mensualidad nueva abre ciclo y la historica cierra el anterior", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const purchase = await seedInstallments(repos, card, { total: 6, charged: 2, today: day(2026, 10, 14) });
    const charge = await seedMovement(repos, {
        accountId: card.id,
        date: "2026-12-15T06:00:00.000Z",
        installmentPurchaseId: purchase.id,
    });
    const historic = await seedMovement(repos, {
        accountId: card.id,
        date: "2026-12-15T06:00:00.000Z",
        installmentPurchaseId: purchase.id,
        installmentNumber: 2,
        billedAtCutOff: true,
    });
    const idsOf = async (cutOff?: CivilDate) =>
        (await run(repos, card.id, cutOff)).items.map((entry) => entry.movement.id);
    assert.deepEqual(await idsOf(), [historic.id]);
    assert.deepEqual(await idsOf(day(2027, 1, 15)), [charge.id]);
});

void test("R12: totals cubre todo el ciclo con cargos, abono, reembolso y proyectados; la pagina 2 no lo cambia", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const debit = await seedDebit(repos, OWNER);
    await seedMovement(repos, { accountId: card.id, date: "2026-11-20T18:00:00.000Z", cents: 1_000 });
    await seedMovement(repos, { accountId: card.id, date: "2026-11-21T18:00:00.000Z", cents: 2_500 });
    await seedMovement(repos, {
        accountId: card.id,
        date: "2026-11-22T18:00:00.000Z",
        cents: 700,
        type: MovementType.TRANSFER,
        destinationAccountId: debit.id,
    });
    await seedMovement(repos, {
        accountId: card.id,
        date: "2026-11-23T18:00:00.000Z",
        cents: 300,
        type: MovementType.INCOME,
    });
    await seedMovement(repos, {
        accountId: debit.id,
        date: "2026-11-24T18:00:00.000Z",
        cents: 4_000,
        type: MovementType.TRANSFER,
        destinationAccountId: card.id,
    });
    await seedInstallments(repos, card, { total: 6, charged: 2, monthly: 1_500, today: day(2026, 9, 14) });
    const first = await run(repos, card.id, undefined, { page: 1, limit: 2 });
    const second = await run(repos, card.id, undefined, { page: 2, limit: 2 });
    const expected = {
        chargesInCents: 4_200,
        chargesCount: 3,
        creditsInCents: 4_300,
        creditsCount: 2,
        projectedInCents: 1_500,
        projectedCount: 1,
        cycleTotalInCents: 5_700,
        owedFromChargesInCents: 0,
        owedFromProjectedInCents: 0,
        owedToMeInCents: 0,
        ownShareInCents: 5_700,
        statementBalanceInCents: null,
        statementPaidInCents: null,
        payableInCents: null,
    };
    assert.deepEqual(first.totals, expected);
    assert.deepEqual(second.totals, expected);
    assert.equal(first.total, 5);
    assert.equal(first.items.length, 2);
    assert.equal(second.items.length, 2);
});

void test("R10: una compra de 6 meses con 2 cargadas proyecta las 4 restantes, cada una en el ciclo que abre su fecha", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const purchase = await seedInstallments(repos, card, { total: 6, charged: 2, today: day(2026, 10, 14) });
    const seen: Record<string, string[]> = {};
    for (const month of [1, 2, 3, 4]) {
        const cutOff = day(2027, month, 15);
        seen[civilToIso(cutOff)] = dates(await run(repos, card.id, cutOff));
    }
    assert.deepEqual(seen, {
        "2027-01-15": ["2026-12-15"],
        "2027-02-15": ["2027-01-15"],
        "2027-03-15": ["2027-02-15"],
        "2027-04-15": ["2027-03-15"],
    });
    assert.deepEqual(dates(await run(repos, card.id)), []);
    const item = (await run(repos, card.id, day(2027, 1, 15))).projected[0];
    assert.deepEqual(item, {
        kind: "INSTALLMENT",
        sourceId: purchase.id,
        description: "Laptop",
        date: day(2026, 12, 15),
        amountInCents: 1_000,
        installmentNumber: 3,
        totalInstallments: 6,
        occurrenceStatus: null,
        owedToMeInCents: 0,
    });
    assert.equal((await run(repos, card.id, day(2027, 5, 15))).projected.length, 0);
});

void test("R10: la ultima mensualidad descuenta el abono parcial y una compra cancelada o sin calendario no se proyecta", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const partial = await seedInstallments(repos, card, { total: 4, today: day(2026, 12, 14) });
    partial.prepayAmount(Money.fromCents(1_500));
    await repos.installmentPurchaseRepository.save(partial);
    const cancelled = await seedInstallments(repos, card, { total: 3, today: day(2026, 12, 14), description: "Baja" });
    cancelled.cancel();
    await repos.installmentPurchaseRepository.save(cancelled);
    const last = (await run(repos, card.id, day(2027, 3, 15))).projected;
    assert.deepEqual(
        last.map((item) => [item.sourceId, item.amountInCents, item.installmentNumber]),
        [[partial.id, 500, 3]],
    );
    assert.deepEqual(
        (await run(repos, card.id, day(2027, 1, 15))).projected.map((item) => item.sourceId),
        [partial.id],
    );
});

void test("R10: un pago recurrente cuya fecha mas processingDays cruza el corte se proyecta en el ciclo siguiente", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const debit = await seedDebit(repos, OWNER);
    const internet = await seedRecurring(repos, {
        userId: OWNER,
        accountId: card.id,
        payDay: 12,
        processingDays: 4,
        startDate: day(2026, 11, 1),
    });
    await seedRecurring(repos, { userId: OWNER, accountId: debit.id, payDay: 12, startDate: day(2026, 11, 1) });
    const january = await run(repos, card.id, day(2027, 1, 15));
    assert.deepEqual(
        january.projected.map((item) => [item.kind, item.sourceId, civilToIso(item.date), item.occurrenceStatus]),
        [["RECURRING_PAYMENT", internet.id, "2026-12-12", "UPCOMING"]],
    );
    assert.equal(january.projected[0].description, "Internet");
    assert.equal(january.projected[0].amountInCents, 59_900);
    const december = await run(repos, card.id);
    assert.deepEqual(
        december.projected.map((item) => [civilToIso(item.date), item.occurrenceStatus]),
        [["2026-11-12", "OVERDUE"]],
    );
});

void test("R10: una ocurrencia confirmada aparece como real en el ciclo de su asiento y no como proyectada", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const internet = await seedRecurring(repos, {
        userId: OWNER,
        accountId: card.id,
        payDay: 12,
        processingDays: 4,
        startDate: day(2026, 12, 1),
    });
    const confirmed = await seedMovement(repos, {
        accountId: card.id,
        date: "2026-12-12T18:00:00.000Z",
        postedDate: day(2026, 12, 16),
        cents: 59_900,
        recurring: { paymentId: internet.id, occurrenceDate: day(2026, 12, 12) },
    });
    const january = await run(repos, card.id, day(2027, 1, 15));
    assert.deepEqual(january.projected, []);
    assert.deepEqual(
        january.items.map((entry) => entry.movement.id),
        [confirmed.id],
    );
    const { posting } = january.items[0];
    assert.equal(posting.status, "IN_PROCESS");
    assert.ok(posting.statement);
    assert.deepEqual(
        [posting.statement.cutOffDate, posting.statement.paidDateCutOffDate, posting.statement.shiftedToNextCycle],
        ["2027-01-15", "2026-12-15", true],
    );
    assert.equal((await run(repos, card.id)).total, 0);
});

void test("R11: la ventana admite 24 ciclos atras y 12 adelante, rechaza fuera de ella y navega por los bordes", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    const oldest = await run(repos, card.id, day(2024, 12, 15));
    assert.equal(oldest.previous, null);
    assert.equal(civilToIso(oldest.next ?? day(1, 1, 1)), "2025-01-15");
    const newest = await run(repos, card.id, day(2027, 12, 15));
    assert.equal(newest.next, null);
    assert.equal(civilToIso(newest.previous ?? day(1, 1, 1)), "2027-11-15");
    for (const outside of [day(2024, 11, 15), day(2028, 1, 15)]) {
        await assert.rejects(run(repos, card.id, outside), (error: unknown) => {
            assert.ok(error instanceof FieldValidationError);
            assert.equal(error.field, "cutOffDate");
            return true;
        });
    }
    await assert.rejects(run(repos, card.id, day(2026, 12, 14)), FieldValidationError);
});

void test("R13: una cuenta ajena o inexistente es NotFoundError y una propia sin ciclo es BusinessConflictError", async () => {
    const repos = createMemoryRepositories();
    const stranger = await seedCard(repos, randomUUID());
    const debit = await seedDebit(repos, OWNER);
    const bare = Account.create({
        id: randomUUID(),
        userId: OWNER,
        name: "Sin corte",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
    });
    await repos.accountRepository.save(bare);
    for (const id of [stranger.id, randomUUID(), "x"]) await assert.rejects(run(repos, id), NotFoundError);
    for (const id of [debit.id, bare.id]) {
        await assert.rejects(run(repos, id), (error: unknown) => {
            assert.ok(error instanceof BusinessConflictError);
            assert.equal(error.message, "account has no statement cycle");
            return true;
        });
    }
});

void test("R14: la banda admite 5000 movimientos y con 5001 responde conflicto", async () => {
    const repos = createMemoryRepositories();
    const card = await seedCard(repos, OWNER);
    for (let index = 0; index < 5_000; index += 1) {
        await seedMovement(repos, { accountId: card.id, date: "2026-12-01T18:00:00.000Z" });
    }
    assert.equal((await run(repos, card.id)).total, 5_000);
    await seedMovement(repos, { accountId: card.id, date: "2026-12-01T18:00:00.000Z" });
    await assert.rejects(run(repos, card.id), (error: unknown) => {
        assert.ok(error instanceof BusinessConflictError);
        assert.equal(error.message, "cycle has too many movements to summarize");
        return true;
    });
});

for (const others of [0, 50]) {
    void test(`R14 R16: con ${String(others)} cuentas mas hace lecturas constantes y ninguna escritura`, async () => {
        const repos = createMemoryRepositories();
        const card = await seedCard(repos, OWNER);
        for (let index = 0; index < others; index += 1) await seedDebit(repos, OWNER, `Cuenta ${String(index)}`);
        await seedRecurring(repos, { userId: OWNER, accountId: card.id, payDay: 12, startDate: day(2026, 11, 1) });
        await seedMovement(repos, { accountId: card.id, date: "2026-11-20T18:00:00.000Z" });
        const accounts = counting(repos.accountRepository);
        const movements = counting(repos.movementRepository);
        const purchases = counting(repos.installmentPurchaseRepository);
        const payments = counting(repos.recurringPaymentRepository);
        const view = new GetStatementCycleView(
            accounts.repo,
            movements.repo,
            purchases.repo,
            payments.repo,
            repos.personalDebtRepository,
            () => CYCLE_NOW,
        );
        const result = await view.execute({ context: demoContext(), accountId: card.id, page: 1, limit: 50 });
        assert.equal(result.total, 1);
        assert.deepEqual(accounts.calls, { findByUser: 1 });
        assert.deepEqual(movements.calls, { findByAccountsInBand: 1 });
        assert.deepEqual(purchases.calls, { findActiveByAccounts: 1 });
        assert.deepEqual(payments.calls, { findAllByUser: 1, findConfirmedOccurrences: 1 });
    });
}
