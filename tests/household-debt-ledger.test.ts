import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { InMemoryCrossBalanceRepository } from "../src/infrastructure/memory/in-memory-cross-balance-repository.js";
import { Money } from "../src/domain/value-objects/money.js";

const LOW = "00000000-0000-4000-8000-000000000001";
const HIGH = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const cents = (value: number): Money => Money.fromCents(value);

function setup() {
    const repository = new InMemoryCrossBalanceRepository();
    return { repository, ledger: new CrossBalanceLedger(repository) };
}

async function rows(repository: InMemoryCrossBalanceRepository): Promise<[string, string, number][]> {
    return (await repository.findByGroup(GROUP)).map((row) => [row.userAId, row.userBId, row.amount.amountInCents]);
}

void test("R12: recordDebt hace que el deudor deba al acreedor con ids en ambos ordenes", async () => {
    const lowOwes = setup();
    await lowOwes.ledger.recordDebt(GROUP, LOW, HIGH, cents(300));
    assert.deepEqual(await rows(lowOwes.repository), [[LOW, HIGH, 300]]);

    const highOwes = setup();
    await highOwes.ledger.recordDebt(GROUP, HIGH, LOW, cents(300));
    assert.deepEqual(await rows(highOwes.repository), [[LOW, HIGH, -300]]);
});

void test("R12: reverseDebt por un cobro parcial y por el resto deja el par en cero", async () => {
    const { repository, ledger } = setup();
    await ledger.recordDebt(GROUP, LOW, HIGH, cents(1_000));
    await ledger.reverseDebt(GROUP, LOW, HIGH, cents(400));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 600]]);
    await ledger.reverseDebt(GROUP, LOW, HIGH, cents(600));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 0]]);
});

void test("R12: escenario del diseño: deuda de 300 de B a A mas un gasto de B para A de 100 netean a 200; cobrar 200 deja cero", async () => {
    const { repository, ledger } = setup();
    await ledger.recordDebt(GROUP, HIGH, LOW, cents(300));
    await ledger.record({ groupId: GROUP, paidBy: HIGH }, [{ userId: LOW, amount: cents(100) }]);
    assert.deepEqual(await rows(repository), [[LOW, HIGH, -200]]);
    await ledger.reverseDebt(GROUP, HIGH, LOW, cents(200));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 0]]);
});

void test("R12: los ids en mayusculas dan el mismo par y anular el monto completo revierte el alta", async () => {
    const { repository, ledger } = setup();
    await ledger.recordDebt(GROUP, HIGH.toUpperCase(), LOW.toUpperCase(), cents(500));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, -500]]);
    await ledger.reverseDebt(GROUP, HIGH, LOW, cents(500));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 0]]);
});

void test("R12: recordLoan y reverseLoan delegan en recordDebt y reverseDebt con el prestatario como deudor", async () => {
    const viaLoan = setup();
    const viaDebt = setup();
    await viaLoan.ledger.recordLoan({ groupId: GROUP, lenderId: LOW, borrowerId: HIGH }, cents(700));
    await viaDebt.ledger.recordDebt(GROUP, HIGH, LOW, cents(700));
    assert.deepEqual(await rows(viaLoan.repository), await rows(viaDebt.repository));
    await viaLoan.ledger.reverseLoan({ groupId: GROUP, lenderId: LOW, borrowerId: HIGH }, cents(200));
    await viaDebt.ledger.reverseDebt(GROUP, HIGH, LOW, cents(200));
    assert.deepEqual(await rows(viaLoan.repository), await rows(viaDebt.repository));
});
