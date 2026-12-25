import { billedAtCutOff } from "./support/historic-movement.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ListCardCutoffs } from "../src/application/use-cases/list-card-cutoffs.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import type { Account } from "../src/domain/entities/account.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { counting } from "./support/counting-repositories.js";
import { ctx } from "./support/installment-world.js";
import {
    DEC_20,
    MAZATLAN,
    MEXICO_CITY,
    charge,
    initialDebt,
    newCard,
    newDebit,
    newId,
    pay,
    refund,
} from "./support/statement-payable-world.js";

const USER = randomUUID();

const world = () => createMemoryRepositories({ seedCatalog: false });
type Repos = ReturnType<typeof world>;

async function rowOf(repos: Repos, card: Account, now = DEC_20, zone = MAZATLAN, max?: number) {
    const useCase = new ListCardCutoffs(
        repos.accountRepository,
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        () => now,
        fixedTimeZoneResolver(zone),
        max,
    );
    const rows = await useCase.execute({ context: ctx(USER) });
    return rows.find((row) => row.accountId === card.id) ?? assert.fail("card row missing");
}

const statement = (row: Awaited<ReturnType<typeof rowOf>>) => [
    row.statementBalanceInCents,
    row.statementPaidInCents,
    row.payableInCents,
    row.unbilledInCents,
];

async function bbva(repos: Repos, props: { paymentDueDays?: number | null } = {}) {
    return newCard(repos, USER, { cutOffDay: 6, paymentDueDays: props.paymentDueDays });
}

void test("R1 R4: the human's case: closed statement at zero, everything posterior, previous fields untouched", async () => {
    const repos = world();
    const card = await bbva(repos);
    for (const [cents, date] of [
        [100_000, "2026-12-10T19:00:00Z"],
        [60_000, "2026-12-12T19:00:00Z"],
        [22_483, "2026-12-18T19:00:00Z"],
    ] as const)
        await charge(repos, card, cents, date);
    const row = await rowOf(repos, card);
    assert.deepEqual(
        [row.statementCutOffDate, row.statementDueDate, row.daysUntilStatementDue],
        ["2026-12-06", "2026-12-26", 6],
    );
    assert.deepEqual(statement(row), [0, 0, 0, 182_483]);
    assert.deepEqual(
        [row.balanceInCents, row.nextCutOffDate, row.currentPaymentDueDate, row.nextPaymentDueDate],
        [182_483, "2027-01-06", "2026-12-26", "2027-01-26"],
    );
});

void test("R2: unpaid statement, partial payment and full payment of the statement and the later charges", async () => {
    const repos = world();
    const card = await bbva(repos);
    const debit = await newDebit(repos, USER);
    await charge(repos, card, 100_000, "2026-11-20T19:00:00Z");
    await charge(repos, card, 30_000, "2026-12-10T19:00:00Z");
    assert.deepEqual(statement(await rowOf(repos, card)), [100_000, 0, 100_000, 30_000]);
    await pay(repos, debit, card, 40_000, "2026-12-15T19:00:00Z");
    assert.deepEqual(statement(await rowOf(repos, card)), [100_000, 40_000, 60_000, 30_000]);
    await pay(repos, debit, card, 90_000, "2026-12-16T19:00:00Z");
    assert.deepEqual(statement(await rowOf(repos, card)), [100_000, 100_000, 0, 0]);
});

void test("R2: a refund after the cutoff does not count as payment; it only lowers the payable through the debt cap", async () => {
    const repos = world();
    const card = await bbva(repos);
    await charge(repos, card, 100_000, "2026-11-20T19:00:00Z");
    await charge(repos, card, 30_000, "2026-12-10T19:00:00Z");
    await refund(repos, card, 20_000, "2026-12-12T19:00:00Z");
    assert.deepEqual(statement(await rowOf(repos, card)), [100_000, 0, 100_000, 10_000]);

    const other = world();
    const plain = await bbva(other);
    await charge(other, plain, 100_000, "2026-11-20T19:00:00Z");
    await refund(other, plain, 20_000, "2026-12-12T19:00:00Z");
    assert.deepEqual(statement(await rowOf(other, plain)), [100_000, 0, 80_000, 0]);
});

void test("R3: a balance in favor gives a zero payable and never a negative amount", async () => {
    const repos = world();
    const card = await bbva(repos);
    await charge(repos, card, 5_000, "2026-11-20T19:00:00Z");
    await refund(repos, card, 10_000, "2026-12-12T19:00:00Z");
    const row = await rowOf(repos, card);
    assert.equal(row.balanceInCents, -5_000);
    assert.deepEqual(statement(row), [5_000, 0, 0, 0]);
});

void test("R3: a card with a cutoff but no paymentDueDays has no dates and still has its amounts", async () => {
    const repos = world();
    const card = await bbva(repos, { paymentDueDays: null });
    await charge(repos, card, 30_000, "2026-11-20T19:00:00Z");
    await charge(repos, card, 10_000, "2026-12-10T19:00:00Z");
    const row = await rowOf(repos, card);
    assert.deepEqual(
        [row.statementCutOffDate, row.statementDueDate, row.daysUntilStatementDue],
        ["2026-12-06", null, null],
    );
    assert.deepEqual(statement(row), [30_000, 0, 30_000, 10_000]);
});

void test("R3: a new card is all zeros and an opening balance counts as a previous statement", async () => {
    const repos = world();
    const fresh = await bbva(repos);
    assert.deepEqual(statement(await rowOf(repos, fresh)), [0, 0, 0, 0]);
    const opening = await newCard(repos, USER, { cutOffDay: 6, name: "Con saldo" });
    await initialDebt(repos, opening, 50_000);
    assert.deepEqual(statement(await rowOf(repos, opening)), [50_000, 0, 50_000, 0]);
});

void test("R3 R1: an open cycle never reaches the payable and an overdue statement shows a negative count of days", async () => {
    const repos = world();
    const card = await bbva(repos);
    await charge(repos, card, 100_000, "2026-11-20T19:00:00Z");
    await charge(repos, card, 20_000, "2026-12-10T19:00:00Z");
    assert.deepEqual(statement(await rowOf(repos, card)), [100_000, 0, 100_000, 20_000]);
    const late = await rowOf(repos, card, new Date("2026-12-28T19:00:00Z"));
    assert.deepEqual(
        [late.statementDueDate, late.daysUntilStatementDue, late.payableInCents],
        ["2026-12-26", -2, 100_000],
    );
    const next = await rowOf(repos, card, new Date("2027-01-07T19:00:00Z"));
    assert.deepEqual(
        [next.statementCutOffDate, next.statementBalanceInCents, next.payableInCents],
        ["2027-01-06", 120_000, 120_000],
    );
});

void test("R2 R10: on the cutoff day with NEXT a new installment belongs to the open cycle and a historic one to the closed statement", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 18 });
    const debit = await newDebit(repos, USER);
    const now = new Date("2026-12-18T19:00:00Z");
    await charge(repos, card, 2_000, "2026-11-10T19:00:00Z");
    await charge(repos, card, 3_000, "2026-12-18T19:00:00Z", { installmentPurchaseId: newId() });
    const historic = await charge(repos, card, 700, "2026-12-18T19:00:00Z", { installmentPurchaseId: newId() });
    await repos.movementRepository.save(billedAtCutOff(historic));
    await charge(repos, card, 5_000, "2026-12-18T19:00:00Z");
    await pay(repos, debit, card, 1_000, "2026-12-18T19:30:00Z");
    const row = await rowOf(repos, card, now);
    assert.equal(row.statementCutOffDate, "2026-12-18");
    assert.deepEqual(statement(row), [2_700, 1_000, 1_700, 8_000]);
});

void test("R9: cutoff day with CLOSING keeps the day open until the next day", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 18, cycle: PurchaseCycle.CLOSING });
    const debit = await newDebit(repos, USER);
    await charge(repos, card, 2_000, "2026-11-10T19:00:00Z");
    await charge(repos, card, 3_000, "2026-12-18T19:00:00Z", { installmentPurchaseId: newId() });
    await charge(repos, card, 5_000, "2026-12-18T19:00:00Z");
    await pay(repos, debit, card, 1_000, "2026-12-18T19:30:00Z");
    const onDay = await rowOf(repos, card, new Date("2026-12-18T19:45:00Z"));
    assert.equal(onDay.statementCutOffDate, "2026-11-18");
    assert.deepEqual(statement(onDay), [2_000, 1_000, 1_000, 8_000]);
    const after = await rowOf(repos, card, new Date("2026-12-19T19:00:00Z"));
    assert.equal(after.statementCutOffDate, "2026-12-18");
    assert.deepEqual(statement(after), [9_000, 0, 9_000, 0]);
});

void test("R10: the boundary instant falls on different days in Mazatlan and Mexico City", async () => {
    const instant = "2026-12-18T06:30:00Z";
    const cases: [string, number[]][] = [
        [MAZATLAN, [4_000, 0, 4_000, 0]],
        [MEXICO_CITY, [0, 0, 0, 4_000]],
    ];
    for (const [zone, expected] of cases) {
        const repos = world();
        const card = await newCard(repos, USER, { cutOffDay: 18 });
        await charge(repos, card, 4_000, instant);
        assert.deepEqual(statement(await rowOf(repos, card, DEC_20, zone)), expected, zone);
    }
});

void test("R10: 23:59 and 00:00 local of the cutoff day in each zone", async () => {
    const cases: [string, string, number[]][] = [
        [MEXICO_CITY, "2026-12-18T05:59:00Z", [4_000, 0, 4_000, 0]],
        [MEXICO_CITY, "2026-12-18T06:00:00Z", [0, 0, 0, 4_000]],
        [MAZATLAN, "2026-12-18T06:59:00Z", [4_000, 0, 4_000, 0]],
        [MAZATLAN, "2026-12-18T07:00:00Z", [0, 0, 0, 4_000]],
    ];
    for (const [zone, instant, expected] of cases) {
        const repos = world();
        const card = await newCard(repos, USER, { cutOffDay: 18 });
        await charge(repos, card, 4_000, instant);
        assert.deepEqual(statement(await rowOf(repos, card, DEC_20, zone)), expected, `${zone} ${instant}`);
    }
});

void test("R9: a deferred posting dated before the cutoff but posted after is posterior", async () => {
    const repos = world();
    const card = await bbva(repos);
    await charge(repos, card, 100_000, "2026-11-20T19:00:00Z");
    await charge(repos, card, 8_000, "2026-12-03T19:00:00Z", { postedDate: { year: 2026, month: 12, day: 8 } });
    assert.deepEqual(statement(await rowOf(repos, card)), [100_000, 0, 100_000, 8_000]);
});

void test("R11: one band read for every card with cutoff, none when dias filters all of them out", async () => {
    const repos = world();
    for (let index = 0; index < 4; index += 1) await newCard(repos, USER, { cutOffDay: 6, name: `T${String(index)}` });
    const counted = counting(repos.movementRepository);
    const build = () =>
        new ListCardCutoffs(
            repos.accountRepository,
            repos.installmentPurchaseRepository,
            counted.repo,
            () => DEC_20,
            fixedTimeZoneResolver(MAZATLAN),
        );
    await build().execute({ context: ctx(USER) });
    assert.equal(counted.calls.findByAccountsInBand, 1);
    await build().execute({ context: ctx(USER), withinDays: 3 });
    assert.equal(counted.calls.findByAccountsInBand, 1);
});

void test("R11: an overflowing band nulls the seven fields and leaves the rest of the row", async () => {
    const repos = world();
    const card = await bbva(repos);
    for (const day of [8, 9, 10]) await charge(repos, card, 100, `2026-12-${String(day).padStart(2, "0")}T19:00:00Z`);
    const row = await rowOf(repos, card, DEC_20, MAZATLAN, 2);
    assert.deepEqual(
        [
            row.statementCutOffDate,
            row.statementDueDate,
            row.daysUntilStatementDue,
            row.statementBalanceInCents,
            row.statementPaidInCents,
            row.payableInCents,
            row.unbilledInCents,
        ],
        [null, null, null, null, null, null, null],
    );
    assert.equal(row.balanceInCents, 300);
});

void test("R12: another user's movements do not change the payable of mine", async () => {
    const repos = world();
    const mine = await bbva(repos);
    await charge(repos, mine, 10_000, "2026-11-20T19:00:00Z");
    const before = statement(await rowOf(repos, mine));
    const theirs = await newCard(repos, randomUUID(), { cutOffDay: 6 });
    await charge(repos, theirs, 90_000, "2026-12-10T19:00:00Z");
    assert.deepEqual(statement(await rowOf(repos, mine)), before);
});
