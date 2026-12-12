import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { CreditLimitExceededError, InvalidTransferError, NegativeBalanceError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

const cents = (value: number): Money => Money.fromCents(value);

function debit(funds: number, type = AccountType.DEBIT): Account {
    const account = Account.create({ id: "a-1", userId: "u-1", name: "Cuenta", type });
    if (funds > 0) account.applyMovement(MovementType.INCOME, cents(funds));
    return account;
}

function card(limit: number, used = 0, reserved = 0): Account {
    const account = Account.create({
        id: "c-1",
        userId: "u-1",
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: limit,
    });
    if (used > 0) account.applyMovement(MovementType.EXPENSE, cents(used));
    if (reserved > 0) account.reserveCredit(cents(reserved));
    return account;
}

function thrownBy(action: () => void): unknown {
    try {
        action();
    } catch (error) {
        return error;
    }
    return assert.fail("la operacion debia fallar");
}

void test("R4: una cuenta DEBIT o CASH sin saldo lleva su saldo exacto en NegativeBalanceError", () => {
    for (const type of [AccountType.DEBIT, AccountType.CASH]) {
        const expense = thrownBy(() => {
            debit(1_000, type).applyMovement(MovementType.EXPENSE, cents(1_001));
        });
        assert.ok(expense instanceof NegativeBalanceError);
        assert.equal(expense.availableInCents, 1_000);
        const transfer = thrownBy(() => {
            debit(250, type).transferOut(cents(251));
        });
        assert.ok(transfer instanceof NegativeBalanceError);
        assert.equal(transfer.availableInCents, 250);
    }
    const empty = thrownBy(() => {
        debit(0).applyMovement(MovementType.EXPENSE, cents(1));
    });
    assert.ok(empty instanceof NegativeBalanceError);
    assert.equal(empty.availableInCents, 0);
});

void test("R4: una tarjeta al limite exacto acepta el cargo y un centavo mas reporta el credito libre", () => {
    const exact = card(10_000);
    exact.applyMovement(MovementType.EXPENSE, cents(10_000));
    assert.equal(exact.currentBalance.amountInCents, 10_000);

    const over = thrownBy(() => {
        card(10_000).applyMovement(MovementType.EXPENSE, cents(10_001));
    });
    assert.ok(over instanceof CreditLimitExceededError);
    assert.equal(over.availableInCents, 10_000);

    const partial = thrownBy(() => {
        card(10_000, 6_000).transferOut(cents(4_001));
    });
    assert.ok(partial instanceof CreditLimitExceededError);
    assert.equal(partial.availableInCents, 4_000);
});

void test("R4: la reserva MSI reduce el credito libre y una tarjeta ya sobre el limite reporta cero", () => {
    const reserved = thrownBy(() => {
        card(10_000, 5_000, 3_000).applyMovement(MovementType.EXPENSE, cents(2_001));
    });
    assert.ok(reserved instanceof CreditLimitExceededError);
    assert.equal(reserved.availableInCents, 2_000);

    const full = Account.restore({
        id: "c-2",
        userId: "u-1",
        name: "Llena",
        type: AccountType.CREDIT,
        balance: cents(8_000),
        creditLimit: cents(10_000),
        cutOffDay: null,
        installmentReserved: cents(5_000),
        createdAt: new Date("2026-12-01T00:00:00Z"),
    });
    const sinCredito = thrownBy(() => {
        full.applyMovement(MovementType.EXPENSE, cents(1));
    });
    assert.ok(sinCredito instanceof CreditLimitExceededError);
    assert.equal(sinCredito.availableInCents, 0);
});

void test("R4: reserveCredit reporta el credito libre antes de reservar", () => {
    const error = thrownBy(() => {
        card(10_000, 2_000, 1_000).reserveCredit(cents(7_001));
    });
    assert.ok(error instanceof CreditLimitExceededError);
    assert.equal(error.availableInCents, 7_000);
});

void test("R4: un fallo no cambia el estado de la cuenta", () => {
    const account = debit(1_000);
    assert.throws(() => {
        account.applyMovement(MovementType.EXPENSE, cents(5_000));
    }, NegativeBalanceError);
    assert.equal(account.currentBalance.amountInCents, 1_000);
});

void test("R6: Movement.create indica el campo de cada combinacion invalida de transferencia", () => {
    const base = { id: "m-1", accountId: "a-1", amountInCents: 100, description: "x" };
    const cases: [string, () => Movement, string][] = [
        ["sin destino", () => Movement.create({ ...base, type: MovementType.TRANSFER }), "destinationAccountId"],
        [
            "mismo origen y destino",
            () => Movement.create({ ...base, type: MovementType.TRANSFER, destinationAccountId: "a-1" }),
            "destinationAccountId",
        ],
        [
            "con categoria",
            () =>
                Movement.create({
                    ...base,
                    type: MovementType.TRANSFER,
                    destinationAccountId: "a-2",
                    category: MovementCategory.RENT,
                }),
            "category",
        ],
        [
            "destino en ingreso",
            () => Movement.create({ ...base, type: MovementType.INCOME, destinationAccountId: "a-2" }),
            "destinationAccountId",
        ],
        [
            "destino en gasto",
            () => Movement.create({ ...base, type: MovementType.EXPENSE, destinationAccountId: "a-2" }),
            "destinationAccountId",
        ],
    ];
    for (const [name, build, field] of cases) {
        const error = thrownBy(() => {
            build();
        });
        assert.ok(error instanceof InvalidTransferError, name);
        assert.equal(error.field, field, name);
    }
});

void test("R4, R6: los constructores con un solo argumento siguen siendo validos y sin dato", () => {
    assert.equal(new NegativeBalanceError("x").availableInCents, undefined);
    assert.equal(new CreditLimitExceededError("x").availableInCents, undefined);
    assert.equal(new InvalidTransferError("x").field, undefined);
});

void test("R6: applyMovement(TRANSFER) lanza InvalidTransferError sin campo", () => {
    const error = thrownBy(() => {
        debit(100).applyMovement(MovementType.TRANSFER, cents(1));
    });
    assert.ok(error instanceof InvalidTransferError);
    assert.equal(error.field, undefined);
});
