import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, PurchaseCycle } from "../src/domain/enums.js";
import { BusinessConflictError, DomainValidationError } from "../src/domain/errors.js";

type CreateProps = Parameters<typeof Account.create>[0];

function create(extra: Partial<CreateProps> = {}): Account {
    return Account.create({
        id: "a",
        userId: "u",
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
        cutOffDay: 15,
        ...extra,
    });
}

void test("R24: una tarjeta nueva usa NEXT por defecto y acepta CLOSING con corte", () => {
    assert.equal(create().cutOffDayPurchaseCycle, PurchaseCycle.NEXT);
    assert.equal(create({ cutOffDayPurchaseCycle: PurchaseCycle.CLOSING }).cutOffDayPurchaseCycle, "CLOSING");
    assert.equal(create({ cutOffDay: null }).cutOffDayPurchaseCycle, PurchaseCycle.NEXT);
});

void test("R24: debito y efectivo no llevan ciclo y rechazan que se les de uno", () => {
    for (const type of [AccountType.DEBIT, AccountType.CASH]) {
        assert.equal(Account.create({ id: "a", userId: "u", name: "x", type }).cutOffDayPurchaseCycle, null);
        assert.throws(
            () => Account.create({ id: "a", userId: "u", name: "x", type, cutOffDayPurchaseCycle: PurchaseCycle.NEXT }),
            DomainValidationError,
        );
    }
});

void test("R24: CLOSING sin cutOffDay se rechaza al crear, y un valor fuera del enum tambien", () => {
    assert.throws(
        () => create({ cutOffDay: null, cutOffDayPurchaseCycle: PurchaseCycle.CLOSING }),
        DomainValidationError,
    );
    assert.throws(() => create({ cutOffDayPurchaseCycle: "SOON" as unknown as PurchaseCycle }), DomainValidationError);
});

void test("R24: update cambia el ciclo, lo conserva si se omite y rechaza cuentas no credito", () => {
    const account = create();
    assert.equal(
        account.update({ name: "Visa", cutOffDayPurchaseCycle: PurchaseCycle.CLOSING }).cutOffDayPurchaseCycle,
        "CLOSING",
    );
    const closing = create({ cutOffDayPurchaseCycle: PurchaseCycle.CLOSING });
    assert.equal(closing.update({ name: "Otra" }).cutOffDayPurchaseCycle, PurchaseCycle.CLOSING);
    const debit = Account.create({ id: "d", userId: "u", name: "Debito", type: AccountType.DEBIT });
    assert.throws(
        () => debit.update({ name: "Debito", cutOffDayPurchaseCycle: PurchaseCycle.NEXT }),
        BusinessConflictError,
    );
});

void test("R24: update deja CLOSING sin corte solo con 409", () => {
    const closing = create({ cutOffDayPurchaseCycle: PurchaseCycle.CLOSING });
    assert.throws(() => closing.update({ name: "Visa", cutOffDay: null }), BusinessConflictError);
    const nextCycle = create({ cutOffDay: null });
    assert.throws(
        () => nextCycle.update({ name: "Visa", cutOffDayPurchaseCycle: PurchaseCycle.CLOSING }),
        BusinessConflictError,
    );
    assert.equal(
        nextCycle.update({ name: "Visa", cutOffDay: 10, cutOffDayPurchaseCycle: PurchaseCycle.CLOSING })
            .cutOffDayPurchaseCycle,
        "CLOSING",
    );
});
