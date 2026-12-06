import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementType } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    CreditLimitExceededError,
    DomainValidationError,
    NegativeBalanceError,
} from "../src/domain/errors.js";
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

function available(account: Account): number | undefined {
    return account.availableCredit?.amountInCents;
}

void test("R1: reserveCredit cabe justo y rechaza un centavo de mas", () => {
    const exact = card(40_000, 20_000);
    exact.reserveCredit(cents(40_000));
    assert.equal(exact.installmentReserved.amountInCents, 60_000);
    assert.equal(available(exact), 0);

    const over = card(40_000, 20_000);
    assert.throws(() => {
        over.reserveCredit(cents(40_001));
    }, CreditLimitExceededError);
    assert.equal(over.installmentReserved.amountInCents, 20_000);
});

void test("R1: availableCredit = limite - max(saldo, 0) - reserva", () => {
    assert.equal(available(card(25_000, 10_000)), 65_000);
    assert.equal(available(card(0, 0)), LIMIT);
});

void test("R1/R25: el saldo a favor no amplia el limite y un gasto lo consume primero", () => {
    const favor = card(-30_000, 20_000);
    assert.equal(favor.balanceInFavor.amountInCents, 30_000);
    assert.equal(available(favor), 80_000);

    favor.applyMovement(MovementType.EXPENSE, cents(50_000));
    assert.equal(favor.currentBalance.amountInCents, 20_000);
    assert.equal(favor.balanceInFavor.amountInCents, 0);
    assert.equal(available(favor), 60_000);

    const tight = card(-30_000, 90_000);
    tight.applyMovement(MovementType.EXPENSE, cents(40_000));
    assert.equal(tight.currentBalance.amountInCents, 10_000);
    assert.throws(() => {
        tight.applyMovement(MovementType.EXPENSE, cents(1));
    }, CreditLimitExceededError);
});

void test("R1: un gasto o traspaso que sobrepasa limite - reserva se rechaza", () => {
    const account = card(10_000, 80_000);
    assert.throws(() => {
        account.applyMovement(MovementType.EXPENSE, cents(10_001));
    }, CreditLimitExceededError);
    assert.throws(() => {
        account.transferOut(cents(10_001));
    }, CreditLimitExceededError);
    account.applyMovement(MovementType.EXPENSE, cents(10_000));
    assert.equal(account.currentBalance.amountInCents, 20_000);
    assert.equal(available(account), 0);
});

void test("R1: los abonos nunca se rechazan, ni con la tarjeta sobre el limite ni hasta saldo negativo", () => {
    const over = card(60_000, 70_000);
    assert.equal(available(over), -30_000);
    over.applyMovement(MovementType.INCOME, cents(1_000));
    assert.equal(over.currentBalance.amountInCents, 59_000);
    over.transferIn(cents(100_000));
    assert.equal(over.currentBalance.amountInCents, -41_000);
    assert.equal(over.balanceInFavor.amountInCents, 41_000);
});

void test("R1: chargeReservedInstallment mueve de reserva a saldo sin comprobar limite", () => {
    const account = card(95_000, 20_000);
    assert.equal(available(account), -15_000);
    account.chargeReservedInstallment(cents(10_000));
    assert.equal(account.currentBalance.amountInCents, 105_000);
    assert.equal(account.installmentReserved.amountInCents, 10_000);
    assert.throws(() => {
        account.chargeReservedInstallment(cents(10_001));
    }, DomainValidationError);
});

void test("R1: cargar una mensualidad no cambia disponible ni deuda total con saldo positivo", () => {
    const account = card(30_000, 40_000);
    const before = available(account);
    account.chargeReservedInstallment(cents(10_000));
    assert.equal(available(account), before);
});

void test("R1: releaseReserve libera lo reservado y rechaza liberar de mas", () => {
    const account = card(0, 20_000);
    account.releaseReserve(cents(5_000));
    assert.equal(account.installmentReserved.amountInCents, 15_000);
    assert.throws(() => {
        account.releaseReserve(cents(15_001));
    }, DomainValidationError);
    assert.equal(account.installmentReserved.amountInCents, 15_000);
});

void test("R1: reservas negativas o cero y cuentas que no son de credito se rechazan", () => {
    const account = card();
    assert.throws(() => {
        account.reserveCredit(cents(0));
    }, DomainValidationError);
    assert.throws(() => {
        account.reserveCredit(cents(-1));
    }, DomainValidationError);
    assert.throws(() => {
        account.releaseReserve(cents(-1));
    }, DomainValidationError);
    const debit = Account.create({ id: "d", userId: "u", name: "Debito", type: AccountType.DEBIT });
    assert.throws(() => {
        debit.reserveCredit(cents(1));
    }, DomainValidationError);
    assert.throws(() => {
        debit.chargeReservedInstallment(cents(1));
    }, DomainValidationError);
    assert.equal(debit.installmentReserved.amountInCents, 0);
    assert.equal(debit.availableCredit, null);
    assert.equal(debit.balanceInFavor.amountInCents, 0);
    assert.throws(() => {
        debit.applyMovement(MovementType.EXPENSE, cents(1));
    }, NegativeBalanceError);
});

void test("R1: refund resta deuda y deja el excedente como saldo a favor", () => {
    const account = card(15_000, 0);
    account.refund(cents(20_000));
    assert.equal(account.currentBalance.amountInCents, -5_000);
    assert.equal(account.balanceInFavor.amountInCents, 5_000);
});

void test("R1: update rechaza un limite menor que max(saldo, 0) + reserva", () => {
    const account = card(30_000, 20_000);
    assert.throws(() => account.update({ name: "Visa", creditLimitInCents: 49_999 }), BusinessConflictError);
    const updated = account.update({ name: "Visa", creditLimitInCents: 50_000 });
    assert.equal(updated.installmentReserved.amountInCents, 20_000);
    assert.equal(available(updated), 0);
    const favor = card(-30_000, 20_000);
    assert.equal(favor.update({ name: "Visa", creditLimitInCents: 20_000 }).creditLimit?.amountInCents, 20_000);
});

void test("R1: clone conserva la reserva sin compartir estado", () => {
    const account = card(0, 20_000);
    const copy = account.clone();
    copy.releaseReserve(cents(20_000));
    assert.equal(account.installmentReserved.amountInCents, 20_000);
    assert.equal(copy.installmentReserved.amountInCents, 0);
});
