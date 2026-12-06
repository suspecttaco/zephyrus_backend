import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { InMemoryCrossBalanceRepository } from "../src/infrastructure/memory/in-memory-cross-balance-repository.js";
import { Money } from "../src/domain/value-objects/money.js";

const LOW = "00000000-0000-4000-8000-000000000001";
const HIGH = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const cents = (value: number): Money => Money.fromCents(value);

async function rows(repository: InMemoryCrossBalanceRepository): Promise<[string, string, number][]> {
    return (await repository.findByGroup(GROUP)).map((row) => [row.userAId, row.userBId, row.amount.amountInCents]);
}

function setup() {
    const repository = new InMemoryCrossBalanceRepository();
    return { repository, ledger: new CrossBalanceLedger(repository) };
}

void test("R5: recordLoan hace que el prestatario deba al prestamista con ids en ambos ordenes", async () => {
    const lowBorrows = setup();
    await lowBorrows.ledger.recordLoan({ groupId: GROUP, lenderId: HIGH, borrowerId: LOW }, cents(700));
    assert.deepEqual(await rows(lowBorrows.repository), [[LOW, HIGH, 700]]);

    const highBorrows = setup();
    await highBorrows.ledger.recordLoan({ groupId: GROUP, lenderId: LOW, borrowerId: HIGH }, cents(700));
    assert.deepEqual(await rows(highBorrows.repository), [[LOW, HIGH, -700]]);
});

void test("R5: los ids en mayusculas dan el mismo par que en minusculas", async () => {
    const { repository, ledger } = setup();
    await ledger.recordLoan(
        { groupId: GROUP, lenderId: HIGH.toUpperCase(), borrowerId: LOW.toUpperCase() },
        cents(100),
    );
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 100]]);
});

void test("R6, R24: reverseLoan por una parte y por el resto deja el par en cero", async () => {
    const { repository, ledger } = setup();
    const loan = { groupId: GROUP, lenderId: HIGH, borrowerId: LOW };
    await ledger.recordLoan(loan, cents(1000));
    await ledger.reverseLoan(loan, cents(400));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 600]]);
    await ledger.reverseLoan(loan, cents(600));
    assert.deepEqual(await rows(repository), [[LOW, HIGH, 0]]);
});

void test("R9: un prestamo se compensa con una deuda de gasto en sentido contrario en una sola fila", async () => {
    const { repository, ledger } = setup();
    await ledger.recordLoan({ groupId: GROUP, lenderId: HIGH, borrowerId: LOW }, cents(300));
    await ledger.record({ groupId: GROUP, paidBy: LOW }, [{ userId: HIGH, amount: cents(500) }]);
    assert.deepEqual(await rows(repository), [[LOW, HIGH, -200]]);
});

void test("R9: la suma de netos de un par es cero con prestamos cruzados", async () => {
    const { repository, ledger } = setup();
    await ledger.recordLoan({ groupId: GROUP, lenderId: HIGH, borrowerId: LOW }, cents(900));
    await ledger.recordLoan({ groupId: GROUP, lenderId: LOW, borrowerId: HIGH }, cents(250));
    const [row] = await repository.findByGroup(GROUP);
    const debt = row.debt();
    assert.ok(debt);
    assert.equal(debt.debtorId, LOW);
    assert.equal(debt.creditorId, HIGH);
    assert.equal(debt.amount.amountInCents, 650);
});
