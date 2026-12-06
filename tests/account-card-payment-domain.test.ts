import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { BusinessConflictError, DomainValidationError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

const LIMIT = 100_000;

function card(balance = 0, reserved = 0): Account {
    return Account.restore({
        id: "a",
        userId: "u",
        name: "Visa",
        type: AccountType.CREDIT,
        balance: Money.fromCents(balance),
        creditLimit: Money.fromCents(LIMIT),
        cutOffDay: 15,
        installmentReserved: Money.fromCents(reserved),
        createdAt: new Date("2026-01-01T00:00:00Z"),
    });
}

const cents = (value: number): Money => Money.fromCents(value);
const available = (account: Account): number | undefined => account.availableCredit?.amountInCents;

function assertIdentity(account: Account): void {
    const used = Math.max(account.currentBalance.amountInCents, 0);
    assert.equal(LIMIT, (available(account) ?? 0) + used + account.installmentReserved.amountInCents);
}

void test("R1: pago parcial resta la deuda y sube el disponible exactamente el monto", () => {
    const account = card(60_000, 10_000);
    const before = available(account) ?? 0;
    account.payCard(cents(25_000));
    assert.equal(account.currentBalance.amountInCents, 35_000);
    assert.equal(available(account), before + 25_000);
    assert.equal(account.installmentReserved.amountInCents, 10_000);
    assertIdentity(account);
});

void test("R1/R4: el pago exacto deja saldo 0 y la reserva intacta", () => {
    const account = card(60_000, 10_000);
    account.payCard(cents(60_000));
    assert.equal(account.currentBalance.amountInCents, 0);
    assert.equal(account.installmentReserved.amountInCents, 10_000);
    assertIdentity(account);
});

void test("R1/R4: D+1 se rechaza con el maximo en el mensaje y sin cambios", () => {
    const account = card(60_000);
    assert.throws(
        () => {
            account.payCard(cents(60_001));
        },
        (error: unknown) =>
            error instanceof BusinessConflictError &&
            error.message === "payment exceeds the card debt; maximum 60000 cents",
    );
    assert.equal(account.currentBalance.amountInCents, 60_000);
});

void test("R1/R4: deuda cero o saldo a favor se rechazan con 'card has no debt'", () => {
    for (const balance of [0, -5_000]) {
        const account = card(balance);
        assert.throws(
            () => {
                account.payCard(cents(1));
            },
            (error: unknown) => error instanceof BusinessConflictError && error.message === "card has no debt",
        );
        assert.equal(account.currentBalance.amountInCents, balance);
    }
});

void test("R4: la reserva con deuda cero no es deuda pagable", () => {
    const account = card(0, 30_000);
    assert.throws(() => {
        account.payCard(cents(1));
    }, BusinessConflictError);
    assert.equal(account.installmentReserved.amountInCents, 30_000);
});

void test("R1: monto cero o negativo es invalido y una cuenta no CREDIT se rechaza", () => {
    for (const amount of [0, -1]) {
        assert.throws(() => {
            card(10_000).payCard(cents(amount));
        }, DomainValidationError);
    }
    const debit = Account.restore({
        id: "d",
        userId: "u",
        name: "Debito",
        type: AccountType.DEBIT,
        balance: Money.fromCents(10_000),
        creditLimit: null,
        cutOffDay: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    assert.throws(() => {
        debit.payCard(cents(1));
    }, DomainValidationError);
    assert.equal(debit.currentBalance.amountInCents, 10_000);
});
