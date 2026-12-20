import { test } from "node:test";
import assert from "node:assert/strict";
import { civilToIso } from "../src/domain/civil-date.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { closedStatementOf, statementPayableOf } from "../src/domain/statement-payable.js";

const input = (
    balanceInCents: number,
    chargesAfterInCents: number,
    paymentsAfterInCents = 0,
    otherCreditsAfterInCents = 0,
) => ({ balanceInCents, chargesAfterInCents, paymentsAfterInCents, otherCreditsAfterInCents });

const row = (result: ReturnType<typeof statementPayableOf>) => [
    result.statementBalanceInCents,
    result.statementPaidInCents,
    result.payableInCents,
    result.unbilledInCents,
];

void test("R2: the table cases of the design give statement balance, paid, payable and unbilled", () => {
    const table: [string, ReturnType<typeof input>, number[]][] = [
        ["1 caso del humano", input(182_483, 182_483), [0, 0, 0, 182_483]],
        ["2 estado sin pagar", input(130_000, 30_000), [100_000, 0, 100_000, 30_000]],
        ["3 pago parcial posterior", input(90_000, 30_000, 40_000), [100_000, 40_000, 60_000, 30_000]],
        ["4 pago total", input(0, 30_000, 130_000), [100_000, 100_000, 0, 0]],
        ["5 reembolso con cargos posteriores", input(110_000, 30_000, 0, 20_000), [100_000, 0, 100_000, 10_000]],
        ["5b reembolso sin cargos posteriores", input(80_000, 0, 0, 20_000), [100_000, 0, 80_000, 0]],
        ["6 saldo a favor", input(-5_000, 0, 5_000), [0, 0, 0, 0]],
        ["7 pago antes del corte", input(70_000, 0), [70_000, 0, 70_000, 0]],
        ["10 tarjeta nueva", input(0, 0), [0, 0, 0, 0]],
        ["11 saldo inicial sin movimientos", input(50_000, 0), [50_000, 0, 50_000, 0]],
        ["13 ciclo abierto", input(20_000, 20_000), [0, 0, 0, 20_000]],
        ["9 con cargos posteriores", input(40_000, 10_000), [30_000, 0, 30_000, 10_000]],
    ];
    for (const [name, values, expected] of table) assert.deepEqual(row(statementPayableOf(values)), expected, name);
});

void test("R3: a balance in favor or an overpayment never yields a negative amount", () => {
    for (const result of [
        statementPayableOf(input(-5_000, 0)),
        statementPayableOf(input(-5_000, 2_000, 9_000)),
        statementPayableOf(input(-1, 0, 0, 1)),
    ]) {
        for (const value of row(result)) assert.ok(value >= 0);
        assert.equal(result.payableInCents, 0);
        assert.equal(result.unbilledInCents, 0);
    }
});

void test("R2: invariants over a deterministic sweep of balances and activity", () => {
    const values = [0, 1, 5_000, 30_000, 100_000, 182_483];
    for (const balance of [-5_000, ...values]) {
        for (const charges of values) {
            for (const payments of values) {
                for (const others of values) {
                    const result = statementPayableOf(input(balance, charges, payments, others));
                    const debt = Math.max(balance, 0);
                    const label = `${String(balance)} ${String(charges)} ${String(payments)} ${String(others)}`;
                    assert.ok(result.payableInCents >= 0 && result.payableInCents <= debt, label);
                    assert.equal(result.payableInCents + result.unbilledInCents, debt, label);
                    assert.ok(result.statementPaidInCents <= result.statementBalanceInCents, label);
                    assert.ok(result.payableInCents <= result.statementBalanceInCents, label);
                    const morePaid = statementPayableOf(
                        input(Math.max(balance - 1, -5_000), charges, payments + 1, others),
                    );
                    if (balance > 0 && result.payableInCents > 0) {
                        assert.ok(morePaid.payableInCents < result.payableInCents, `payment lowers ${label}`);
                    }
                }
            }
        }
    }
});

void test("R2: another credit never lowers the payable while the debt stays above the statement", () => {
    const without = statementPayableOf(input(130_000, 30_000));
    const withRefund = statementPayableOf(input(110_000, 30_000, 0, 20_000));
    assert.equal(withRefund.payableInCents, without.payableInCents);
    assert.equal(withRefund.unbilledInCents, without.unbilledInCents - 20_000);
});

void test("R2: unsafe or negative inputs throw the domain error", () => {
    for (const bad of [
        input(Number.MAX_SAFE_INTEGER + 2, 0),
        input(0, Number.MAX_SAFE_INTEGER + 2),
        input(0, 0, 1.5),
        input(0, 0, 0, Number.NaN),
        input(0, -1),
    ]) {
        assert.throws(() => statementPayableOf(bad), DomainValidationError);
    }
    assert.throws(
        () => statementPayableOf(input(Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER)),
        DomainValidationError,
    );
});

const card = (
    cutOffDay: number,
    cycle: PurchaseCycle | null = PurchaseCycle.NEXT,
    paymentDueDays: number | null = 20,
) => ({
    cutOffDay,
    cutOffDayPurchaseCycle: cycle,
    paymentDueDays,
});
const closed = (account: ReturnType<typeof card>, year: number, month: number, day: number) => {
    const result = closedStatementOf(account, { year, month, day });
    return [civilToIso(result.cutOffDate), result.dueDate === null ? null : civilToIso(result.dueDate)];
};

void test("R1: the closed statement is the cutoff before the current cycle, with the due date", () => {
    assert.deepEqual(closed(card(6), 2026, 12, 20), ["2026-12-06", "2026-12-26"]);
    assert.deepEqual(closed(card(6), 2026, 12, 6), ["2026-12-06", "2026-12-26"]);
    assert.deepEqual(closed(card(6), 2026, 12, 5), ["2026-11-06", "2026-11-26"]);
    assert.deepEqual(closed(card(6, PurchaseCycle.NEXT, null), 2026, 12, 20), ["2026-12-06", null]);
});

void test("R1: on the cutoff day NEXT already closed it and CLOSING keeps it open until the next day", () => {
    assert.deepEqual(closed(card(18, PurchaseCycle.NEXT), 2026, 12, 18)[0], "2026-12-18");
    assert.deepEqual(closed(card(18, PurchaseCycle.CLOSING), 2026, 12, 18)[0], "2026-11-18");
    assert.deepEqual(closed(card(18, PurchaseCycle.CLOSING), 2026, 12, 19)[0], "2026-12-18");
    assert.deepEqual(closed(card(18, null), 2026, 12, 18)[0], "2026-12-18");
});

void test("R1: day 31, February, leap year and year change", () => {
    assert.equal(closed(card(31), 2027, 2, 15)[0], "2027-01-31");
    assert.equal(closed(card(31), 2027, 3, 1)[0], "2027-02-28");
    assert.equal(closed(card(31), 2028, 2, 15)[0], "2028-01-31");
    assert.equal(closed(card(31), 2028, 3, 1)[0], "2028-02-29");
    assert.equal(closed(card(6), 2027, 1, 3)[0], "2026-12-06");
    assert.equal(closed(card(31), 2027, 1, 3)[0], "2026-12-31");
});
