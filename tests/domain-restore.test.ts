import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { Movement } from "../src/domain/entities/movement.js";
import { User } from "../src/domain/entities/user.js";
import { AccountType, MovementCategory, MovementType, PurchaseCycle } from "../src/domain/enums.js";
import {
    CreditLimitExceededError,
    DomainValidationError,
    NegativeBalanceError,
    UniqueConstraintViolationError,
} from "../src/domain/errors.js";
import { Email } from "../src/domain/value-objects/email.js";
import { Money } from "../src/domain/value-objects/money.js";

const createdAt = new Date("2026-01-02T03:04:05.678Z");

void test("Account.restore conserva saldo, límite, corte y createdAt", () => {
    const account = Account.restore({
        id: "a",
        userId: "u",
        name: "Tarjeta",
        type: AccountType.CREDIT,
        balance: Money.fromCents(30_000),
        creditLimit: Money.fromCents(100_000),
        cutOffDay: 15,
        createdAt,
    });
    assert.equal(account.currentBalance.amountInCents, 30_000);
    assert.equal(account.availableCredit?.amountInCents, 70_000);
    assert.equal(account.cutOffDay, 15);
    assert.equal(account.createdAt.getTime(), createdAt.getTime());
});

void test("N41: Account.restore conserva paymentDueDays, lo omitido es null y fuera de rango se rechaza", () => {
    const base = {
        id: "a",
        userId: "u",
        name: "Tarjeta",
        type: AccountType.CREDIT,
        balance: Money.fromCents(0),
        creditLimit: Money.fromCents(100_000),
        cutOffDay: 15,
        createdAt,
    };
    assert.equal(Account.restore({ ...base, paymentDueDays: 20 }).paymentDueDays, 20);
    assert.equal(Account.restore(base).paymentDueDays, null);
    assert.equal(Account.restore({ ...base, paymentDueDays: 20 }).clone().paymentDueDays, 20);
    assert.throws(() => Account.restore({ ...base, paymentDueDays: 29 }), DomainValidationError);
});

void test("Account.restore revalida las invariantes de saldo", () => {
    assert.throws(
        () =>
            Account.restore({
                id: "a",
                userId: "u",
                name: "Débito",
                type: AccountType.DEBIT,
                balance: Money.fromCents(-1),
                creditLimit: null,
                cutOffDay: null,
                createdAt,
            }),
        NegativeBalanceError,
    );
    const overLimit = Account.restore({
        id: "a",
        userId: "u",
        name: "Crédito",
        type: AccountType.CREDIT,
        balance: Money.fromCents(200),
        creditLimit: Money.fromCents(100),
        cutOffDay: null,
        createdAt,
    });
    assert.equal(overLimit.availableCredit?.amountInCents, -100);
    assert.throws(() => {
        overLimit.applyMovement(MovementType.EXPENSE, Money.fromCents(1));
    }, CreditLimitExceededError);
});

void test("N42 R1: Account.restore conserva reserva y ciclo, y los omitidos valen 0 y NEXT en crédito", () => {
    const base = {
        id: "a",
        userId: "u",
        name: "Tarjeta",
        type: AccountType.CREDIT,
        balance: Money.fromCents(10_000),
        creditLimit: Money.fromCents(100_000),
        cutOffDay: 15,
        createdAt,
    };
    const restored = Account.restore({
        ...base,
        installmentReserved: Money.fromCents(30_000),
        cutOffDayPurchaseCycle: PurchaseCycle.CLOSING,
    });
    assert.equal(restored.installmentReserved.amountInCents, 30_000);
    assert.equal(restored.cutOffDayPurchaseCycle, PurchaseCycle.CLOSING);
    assert.equal(restored.availableCredit?.amountInCents, 60_000);
    assert.equal(restored.clone().installmentReserved.amountInCents, 30_000);
    assert.equal(restored.clone().cutOffDayPurchaseCycle, PurchaseCycle.CLOSING);
    assert.equal(Account.restore(base).installmentReserved.amountInCents, 0);
    assert.equal(Account.restore(base).cutOffDayPurchaseCycle, PurchaseCycle.NEXT);
    const debit = Account.restore({ ...base, type: AccountType.DEBIT, creditLimit: null, cutOffDay: null });
    assert.equal(debit.cutOffDayPurchaseCycle, null);
});

void test("Movement.restore no regenera fechas ni aplica reglas de create", () => {
    const date = new Date("2026-03-04T05:06:07.008Z");
    const movement = Movement.restore({
        id: "m",
        accountId: "a",
        destinationAccountId: null,
        type: MovementType.EXPENSE,
        amount: Money.fromCents(500),
        category: MovementCategory.RENT,
        description: "renta",
        date,
        createdAt,
        installmentPurchaseId: "p",
    });
    assert.equal(movement.date.getTime(), date.getTime());
    assert.equal(movement.createdAt.getTime(), createdAt.getTime());
    assert.equal(movement.installmentPurchaseId, "p");
    assert.equal(movement.amount.amountInCents, 500);
});

void test("InstallmentPurchase.restore conserva contadores y getters derivados", () => {
    const purchase = InstallmentPurchase.restore({
        id: "p",
        accountId: "a",
        description: "TV",
        totalAmount: Money.fromCents(120_000),
        totalInstallments: 12,
        paidInstallments: 3,
        advancedInstallments: 2,
        monthlyPayment: Money.fromCents(10_000),
        active: true,
        startDate: createdAt,
        createdAt,
    });
    assert.equal(purchase.remainingInstallments, 7);
    assert.equal(purchase.remainingDebt.amountInCents, 70_000);
    assert.equal(purchase.isActive, true);
    assert.equal(purchase.startDate.getTime(), createdAt.getTime());
});

void test("User.restore conserva los campos tal cual", () => {
    const user = User.restore({
        id: "u",
        email: Email.create("A@B.co"),
        passwordHash: "opaque",
        name: "  Nombre ",
        createdAt,
    });
    assert.equal(user.email.toString(), "a@b.co");
    assert.equal(user.name, "  Nombre ");
    assert.equal(user.createdAt.getTime(), createdAt.getTime());
});

void test("DomainError conserva cause", () => {
    const cause = { sqlState: "23505" };
    const error = new UniqueConstraintViolationError("x", { cause });
    assert.equal(error.cause, cause);
    assert.equal(new UniqueConstraintViolationError("x").cause, undefined);
});
