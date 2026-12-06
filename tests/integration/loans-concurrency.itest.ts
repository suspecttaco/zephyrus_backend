import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { LoanStatus } from "../../src/domain/enums.js";
import { defineLoanConcurrencyScenarios } from "../contracts/loan-concurrency-contract.js";
import { BORROWER_ID, GROUP_ID, LENDER_ID, around, ctx, loanWorldOn } from "../support/loan-world.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function postgresWorld(wraps: Parameters<typeof loanWorldOn>[1] = {}) {
    const { repos } = await createPostgresBackend(dataSource);
    return loanWorldOn(repos, wraps);
}

defineLoanConcurrencyScenarios("postgres", async () => ({
    world: await postgresWorld(),
    dispose: () => Promise.resolve(),
}));

const storedBalances = async (): Promise<string[]> =>
    (
        await dataSource.query<{ monto_centavos: string }[]>(
            `SELECT monto_centavos FROM saldos_cruzados WHERE grupo_id = $1`,
            [GROUP_ID],
        )
    ).map((row) => row.monto_centavos);

void test("R5, R24: un fallo tras el delta revierte prestamo, abono, saldo y eventos en PostgreSQL", async () => {
    let failAfterDelta = false;
    const injected = new Error("falla tras el delta");
    const world = await postgresWorld({
        events: (inner) =>
            around(inner, {
                append: (target, event) => (failAfterDelta ? Promise.reject(injected) : target.append(event)),
            }),
    });
    const loan = await world.create(ctx(LENDER_ID), { amountInCents: 1000 });
    const eventsBefore = (await world.events()).length;
    const balancesBefore = await storedBalances();

    failAfterDelta = true;
    await assert.rejects(
        world.pay.execute({ context: ctx(BORROWER_ID), loanId: loan.id, amountInCents: 300 }),
        injected,
    );
    await assert.rejects(world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id }), injected);
    await assert.rejects(world.create(ctx(LENDER_ID)), injected);
    failAfterDelta = false;

    assert.deepEqual(await storedBalances(), balancesBefore);
    const stored = await world.repos.loanRepository.findById(loan.id);
    assert.ok(stored);
    assert.equal(stored.remainingBalance.amountInCents, 1000);
    assert.equal(stored.currentStatus, LoanStatus.ACTIVE);
    assert.equal((await world.repos.loanRepository.findByGroup(GROUP_ID)).length, 1);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 0);
    assert.equal((await world.events()).length, eventsBefore);
});

void test("R7: la segunda liquidacion en PostgreSQL es un conflicto y deja un unico abono y el saldo en cero", async () => {
    const world = await postgresWorld();
    const loan = await world.create(ctx(LENDER_ID), { amountInCents: 700 });
    await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id });
    await assert.rejects(world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id }), {
        name: "LoanAlreadySettledError",
    });
    assert.deepEqual(await storedBalances(), ["0"]);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 1);
});
