import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { RegisterCardPayment } from "../../src/application/use-cases/register-card-payment.js";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { BusinessConflictError } from "../../src/domain/errors.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

const context = { ownerUserId: DEMO_USER_ID };

async function setup(cardDebt: number, sourceFunds: number) {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const card = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
    });
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(cardDebt));
    const source = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Debito", type: AccountType.DEBIT });
    source.applyMovement(MovementType.INCOME, Money.fromCents(sourceFunds));
    await repos.accountRepository.save(card);
    await repos.accountRepository.save(source);
    const pay = new RegisterCardPayment(repos.movementRepository, repos.accountRepository, repos.unitOfWork);
    return { repos, card, source, pay };
}

void test("R10: pagos simultaneos que suman mas que la deuda dejan exitos que caben y 409 el resto en PostgreSQL", async () => {
    const { repos, card, source, pay } = await setup(10_000, 100_000);
    const results = await Promise.allSettled(
        Array.from({ length: 8 }, () =>
            pay.execute({ cardAccountId: card.id, sourceAccountId: source.id, amountInCents: 3_000, context }),
        ),
    );
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 3);
    for (const result of results) {
        if (result.status === "rejected") assert.ok(result.reason instanceof BusinessConflictError);
    }
    assert.equal((await repos.accountRepository.findById(card.id))?.currentBalance.amountInCents, 1_000);
    assert.equal((await repos.accountRepository.findById(source.id))?.currentBalance.amountInCents, 91_000);
    const stored = await repos.movementRepository.searchIncomingTransfers(card.id, { page: 1, limit: 10 });
    assert.equal(stored.total, 3);
});

void test("R10: pagos cruzados a dos tarjetas desde un mismo origen no se interbloquean en PostgreSQL", async () => {
    const { repos, card, source, pay } = await setup(5_000, 100_000);
    const other = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Otra",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
    });
    other.applyMovement(MovementType.EXPENSE, Money.fromCents(5_000));
    await repos.accountRepository.save(other);
    await Promise.all(
        [card, other, card, other, card, other].map((target) =>
            pay.execute({ cardAccountId: target.id, sourceAccountId: source.id, amountInCents: 1_000, context }),
        ),
    );
    assert.equal((await repos.accountRepository.findById(card.id))?.currentBalance.amountInCents, 2_000);
    assert.equal((await repos.accountRepository.findById(other.id))?.currentBalance.amountInCents, 2_000);
    assert.equal((await repos.accountRepository.findById(source.id))?.currentBalance.amountInCents, 94_000);
});
