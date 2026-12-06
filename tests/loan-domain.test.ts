import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateOf } from "../src/domain/domain-event-types.js";
import { Loan } from "../src/domain/entities/loan.js";
import { LoanPayment } from "../src/domain/entities/loan-payment.js";
import { LoanStatus } from "../src/domain/enums.js";
import { InvalidLoanError, LoanAlreadySettledError, LoanPaymentExceedsBalanceError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

const LENDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BORROWER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = new Date("2026-12-02T10:00:00.000Z");
const LATER = new Date("2026-12-03T10:00:00.000Z");

function newLoan(amountInCents = 10000): Loan {
    return Loan.create({
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        groupId: GROUP,
        lenderId: LENDER,
        borrowerId: BORROWER,
        loanedAmountInCents: amountInCents,
        description: "renta",
        createdBy: BORROWER,
        now: NOW,
    });
}

void test("R1: create deja el prestamo ACTIVE con saldo igual al monto y fechas del alta", () => {
    const loan = newLoan();
    assert.equal(loan.currentStatus, LoanStatus.ACTIVE);
    assert.equal(loan.remainingBalance.amountInCents, 10000);
    assert.equal(loan.loanedAmount.amountInCents, 10000);
    assert.equal(loan.createdBy, BORROWER);
    assert.equal(loan.date.getTime(), NOW.getTime());
    assert.equal(loan.settledAt, null);
    assert.equal(loan.settledBy, null);
});

void test("R1: createdBy por defecto es el prestamista (uso heredado)", () => {
    const loan = Loan.create({
        id: "x",
        groupId: GROUP,
        lenderId: LENDER.toUpperCase(),
        borrowerId: BORROWER,
        loanedAmountInCents: 5,
        description: "d",
    });
    assert.equal(loan.createdBy, LENDER);
    assert.equal(loan.lenderId, LENDER);
});

void test("R2: la misma persona se rechaza sin distinguir mayusculas", () => {
    for (const borrowerId of [LENDER, LENDER.toUpperCase()]) {
        assert.throws(
            () =>
                Loan.create({
                    id: "x",
                    groupId: GROUP,
                    lenderId: LENDER,
                    borrowerId,
                    loanedAmountInCents: 100,
                    description: "d",
                }),
            InvalidLoanError,
        );
    }
});

void test("R1: monto cero o negativo se rechaza", () => {
    for (const amount of [0, -1]) {
        assert.throws(() => newLoan(amount), InvalidLoanError);
    }
});

void test("R11: restore acepta el estado coherente y rechaza el incoherente", () => {
    const base = newLoan().toProps();
    assert.equal(Loan.restore(base).remainingBalance.amountInCents, 10000);
    const bad = [
        { ...base, lenderId: base.borrowerId },
        { ...base, loanedAmountInCents: 0, remainingInCents: 0 },
        { ...base, remainingInCents: -1 },
        { ...base, remainingInCents: 10001 },
        { ...base, status: LoanStatus.PAID },
        { ...base, remainingInCents: 0 },
        { ...base, settledAt: NOW },
        { ...base, remainingInCents: 0, status: LoanStatus.PAID, settledAt: NOW, settledBy: null },
        { ...base, remainingInCents: 0, status: LoanStatus.PAID, settledAt: null, settledBy: LENDER },
    ];
    for (const props of bad) assert.throws(() => Loan.restore(props), InvalidLoanError);
    const paid = { ...base, remainingInCents: 0, status: LoanStatus.PAID, settledAt: NOW, settledBy: LENDER };
    assert.equal(Loan.restore(paid).currentStatus, LoanStatus.PAID);
});

void test("R21: un abono parcial reduce el saldo y deja el prestamo ACTIVE", () => {
    const loan = newLoan();
    loan.applyPayment(Money.fromCents(4000), { userId: BORROWER, at: LATER });
    assert.equal(loan.remainingBalance.amountInCents, 6000);
    assert.equal(loan.currentStatus, LoanStatus.ACTIVE);
    assert.equal(loan.settledAt, null);
    assert.equal(loan.updatedAt.getTime(), LATER.getTime());
});

void test("R21: un abono por el saldo completo pasa a PAID con settledAt y settledBy", () => {
    const loan = newLoan();
    loan.applyPayment(Money.fromCents(10000), { userId: BORROWER.toUpperCase(), at: LATER });
    assert.equal(loan.remainingBalance.amountInCents, 0);
    assert.equal(loan.currentStatus, LoanStatus.PAID);
    assert.equal(loan.settledAt?.getTime(), LATER.getTime());
    assert.equal(loan.settledBy, BORROWER);
});

void test("R22: un abono de un centavo sobre el saldo y uno sobre PAID dan 409 sin cambiar nada", () => {
    const loan = newLoan();
    assert.throws(() => {
        loan.applyPayment(Money.fromCents(10001), { userId: BORROWER, at: LATER });
    }, LoanPaymentExceedsBalanceError);
    assert.equal(loan.remainingBalance.amountInCents, 10000);
    loan.applyPayment(Money.fromCents(10000), { userId: BORROWER, at: LATER });
    assert.throws(() => {
        loan.applyPayment(Money.fromCents(1), { userId: BORROWER, at: LATER });
    }, LoanAlreadySettledError);
});

void test("R22: un abono de cero o negativo es invalido", () => {
    const loan = newLoan();
    for (const cents of [0, -5]) {
        assert.throws(() => {
            loan.applyPayment(Money.fromCents(cents), { userId: BORROWER, at: LATER });
        }, InvalidLoanError);
    }
});

void test("R7, R20: settle con y sin actor liquida y la segunda vez es InvalidLoanError", () => {
    const withActor = newLoan();
    withActor.settle({ userId: LENDER, at: LATER });
    assert.equal(withActor.settledBy, LENDER);
    assert.equal(withActor.remainingBalance.amountInCents, 0);

    const legacy = newLoan();
    legacy.settle();
    assert.equal(legacy.currentStatus, LoanStatus.PAID);
    assert.equal(legacy.settledBy, LENDER);

    assert.throws(() => {
        legacy.settle();
    }, LoanAlreadySettledError);
    assert.throws(() => {
        legacy.settle();
    }, InvalidLoanError);
});

void test("R21: LoanPayment.create valida monto y saldo posterior", () => {
    const base = {
        id: "p",
        loanId: "l",
        groupId: GROUP,
        amountInCents: 100,
        paidBy: BORROWER,
        remainingAfterInCents: 0,
        now: NOW,
    };
    assert.equal(LoanPayment.create(base).amount.amountInCents, 100);
    assert.equal(LoanPayment.create(base).createdAt.getTime(), NOW.getTime());
    assert.throws(() => LoanPayment.create({ ...base, amountInCents: 0 }), InvalidLoanError);
    assert.throws(() => LoanPayment.create({ ...base, remainingAfterInCents: -1 }), InvalidLoanError);
});

void test("R14: el agregado de los tipos loan.* es loan", () => {
    assert.equal(aggregateOf("loan.registered"), "loan");
    assert.equal(aggregateOf("loan.payment_registered"), "loan");
    assert.equal(aggregateOf("loan.liquidated"), "loan");
});
