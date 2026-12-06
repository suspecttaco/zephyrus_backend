import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expenseDeltas, mergeDeltas, negateDeltas, pairOf } from "../src/domain/cross-balance-deltas.js";
import { CrossBalance } from "../src/domain/entities/cross-balance.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

const LOW = "00000000-0000-4000-8000-000000000001";
const MID = "00000000-0000-4000-8000-000000000002";
const HIGH = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const cents = (value: number): Money => Money.fromCents(value);
const plain = (deltas: ReturnType<typeof expenseDeltas>) =>
    deltas.map((delta) => [delta.userAId, delta.userBId, delta.amount.amountInCents]);

void test("R1: CrossBalance exige ids distintos y userAId menor que userBId", () => {
    assert.throws(() => CrossBalance.create({ groupId: HIGH, userAId: MID, userBId: MID, amount: cents(1) }), {
        name: DomainValidationError.name,
    });
    assert.throws(() => CrossBalance.create({ groupId: HIGH, userAId: HIGH, userBId: LOW, amount: cents(1) }), {
        name: DomainValidationError.name,
    });
    assert.equal(CrossBalance.create({ groupId: HIGH, userAId: LOW, userBId: HIGH, amount: cents(1) }).userAId, LOW);
});

void test("R1: debt() deriva deudor y acreedor del signo y devuelve null en 0", () => {
    const base = { groupId: HIGH, userAId: LOW, userBId: HIGH };
    const aOwes = CrossBalance.create({ ...base, amount: cents(250) }).debt();
    assert.deepEqual(aOwes && [aOwes.debtorId, aOwes.creditorId, aOwes.amount.amountInCents], [LOW, HIGH, 250]);
    const bOwes = CrossBalance.create({ ...base, amount: cents(-250) }).debt();
    assert.deepEqual(bOwes && [bOwes.debtorId, bOwes.creditorId, bOwes.amount.amountInCents], [HIGH, LOW, 250]);
    const settled = CrossBalance.create({ ...base, amount: cents(0) });
    assert.equal(settled.debt(), null);
    assert.equal(settled.isSettled(), true);
});

void test("R1: pairOf firma el delta segun el orden de los UUID", () => {
    assert.deepEqual(plain([pairOf(LOW, HIGH, cents(100))]), [[LOW, HIGH, 100]]);
    assert.deepEqual(plain([pairOf(HIGH, LOW, cents(100))]), [[LOW, HIGH, -100]]);
    assert.deepEqual(plain([pairOf(HIGH.toUpperCase(), LOW, cents(100))]), [[LOW, HIGH, -100]]);
});

void test("R1: un pagador y dos deudores producen un delta por par ordenado", () => {
    const deltas = expenseDeltas(MID, [
        { userId: HIGH, amount: cents(100) },
        { userId: LOW, amount: cents(100) },
        { userId: MID, amount: cents(100) },
    ]);
    assert.deepEqual(plain(deltas), [
        [LOW, MID, 100],
        [MID, HIGH, -100],
    ]);
});

void test("R1: ignora la participacion del pagador y las de monto 0", () => {
    assert.deepEqual(expenseDeltas(LOW, [{ userId: LOW, amount: cents(300) }]), []);
    assert.deepEqual(
        expenseDeltas(LOW, [
            { userId: MID, amount: cents(0) },
            { userId: LOW, amount: cents(50) },
        ]),
        [],
    );
});

void test("R1: varias participaciones del mismo par se agregan en un solo delta", () => {
    const deltas = expenseDeltas(LOW, [
        { userId: HIGH, amount: cents(30) },
        { userId: HIGH, amount: cents(70) },
    ]);
    assert.deepEqual(plain(deltas), [[LOW, HIGH, -100]]);
});

void test("R1: negar invierte los signos y fusionar compensa pares opuestos", () => {
    const forward = expenseDeltas(LOW, [{ userId: HIGH, amount: cents(100) }]);
    const backward = expenseDeltas(HIGH, [{ userId: LOW, amount: cents(100) }]);
    assert.deepEqual(plain(negateDeltas(forward)), [[LOW, HIGH, 100]]);
    assert.deepEqual(mergeDeltas(forward, backward), []);
    assert.deepEqual(mergeDeltas(forward, negateDeltas(forward)), []);
    assert.deepEqual(plain(mergeDeltas(forward, forward)), [[LOW, HIGH, -200]]);
});

void test("R1/R11: los deltas fusionados salen en orden ascendente de par, sin importar la entrada", () => {
    const merged = mergeDeltas(
        [pairOf(HIGH, MID, cents(1))],
        [pairOf(MID, LOW, cents(2))],
        [pairOf(HIGH, LOW, cents(3))],
        [pairOf(LOW, MID, cents(4))],
    );
    assert.deepEqual(
        merged.map((delta) => `${delta.userAId.slice(-2)}-${delta.userBId.slice(-2)}`),
        ["01-02", "01-ff", "02-ff"],
    );
    assert.deepEqual(merged.map((delta) => delta.amount.amountInCents).slice(0, 1), [2]);
});

void test("R1: el dominio de saldos no importa Express ni infraestructura", () => {
    const files = [
        join(import.meta.dirname, "../src/domain/cross-balance-deltas.ts"),
        join(import.meta.dirname, "../src/domain/entities/cross-balance.ts"),
        join(import.meta.dirname, "../src/domain/repositories/cross-balance-repository.ts"),
    ];
    for (const file of files) {
        assert.doesNotMatch(
            readFileSync(file, "utf8"),
            /from\s+["'](express|typeorm|pg)["']|infrastructure|presentation/,
        );
    }
});
