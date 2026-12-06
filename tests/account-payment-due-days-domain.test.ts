import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { BusinessConflictError, DomainValidationError } from "../src/domain/errors.js";

function credit(extra: { cutOffDay?: number | null; paymentDueDays?: number | null } = {}): Account {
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

void test("R1: create acepta 1 y 28 y null por defecto", () => {
    assert.equal(credit({ paymentDueDays: 1 }).paymentDueDays, 1);
    assert.equal(credit({ paymentDueDays: 28 }).paymentDueDays, 28);
    assert.equal(credit().paymentDueDays, null);
    assert.equal(credit({ paymentDueDays: null }).paymentDueDays, null);
});

void test("R1: create rechaza 0, 29 y no enteros", () => {
    for (const bad of [0, 29, 1.5, -3, Number.NaN]) {
        assert.throws(() => credit({ paymentDueDays: bad }), DomainValidationError);
    }
});

void test("R1: create rechaza dias en cuenta no credito o sin corte", () => {
    assert.throws(
        () => Account.create({ id: "a", userId: "u", name: "Debito", type: AccountType.DEBIT, paymentDueDays: 5 }),
        DomainValidationError,
    );
    assert.throws(
        () =>
            Account.create({
                id: "a",
                userId: "u",
                name: "Debito",
                type: AccountType.DEBIT,
                cutOffDay: 5,
                paymentDueDays: 5,
            }),
        DomainValidationError,
    );
    assert.throws(() => credit({ cutOffDay: null, paymentDueDays: 5 }), DomainValidationError);
});

void test("R1: update conserva con undefined, borra con null y fija un valor", () => {
    const base = credit({ paymentDueDays: 20 });
    assert.equal(base.update({ name: "Visa" }).paymentDueDays, 20);
    assert.equal(base.update({ name: "Visa", paymentDueDays: null }).paymentDueDays, null);
    assert.equal(base.update({ name: "Visa", paymentDueDays: 7 }).paymentDueDays, 7);
    assert.equal(base.update({ name: "Visa", paymentDueDays: 7 }).clone().paymentDueDays, 7);
});

void test("R1: update rechaza formato invalido con DomainValidationError", () => {
    for (const bad of [0, 29, 2.5]) {
        assert.throws(() => credit().update({ name: "Visa", paymentDueDays: bad }), DomainValidationError);
    }
});

void test("R1: update en cuenta no credito o sin corte lanza BusinessConflictError", () => {
    const debit = Account.create({ id: "a", userId: "u", name: "Debito", type: AccountType.DEBIT });
    assert.throws(() => debit.update({ name: "Debito", paymentDueDays: 5 }), BusinessConflictError);
    assert.equal(debit.update({ name: "Debito", paymentDueDays: null }).paymentDueDays, null);
    const noCut = credit({ cutOffDay: null });
    assert.throws(() => noCut.update({ name: "Visa", paymentDueDays: 5 }), BusinessConflictError);
});

void test("R1: quitar el corte con dias vigentes falla salvo que la peticion borre los dias", () => {
    const base = credit({ paymentDueDays: 20 });
    assert.throws(() => base.update({ name: "Visa", cutOffDay: null }), BusinessConflictError);
    const cleared = base.update({ name: "Visa", cutOffDay: null, paymentDueDays: null });
    assert.equal(cleared.cutOffDay, null);
    assert.equal(cleared.paymentDueDays, null);
    assert.equal(credit().update({ name: "Visa", cutOffDay: null }).cutOffDay, null);
    const together = credit().update({ name: "Visa", cutOffDay: 10, paymentDueDays: 5 });
    assert.equal(together.paymentDueDays, 5);
});
