import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { defineInvestmentConcurrencyScenarios } from "../contracts/investment-concurrency-contract.js";
import { ADMIN_ID, GROUP_ID, MEMBER_ID, around, ctx, investmentWorldOn } from "../support/investment-world.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function postgresWorld(wraps: Parameters<typeof investmentWorldOn>[1] = {}) {
    const { repos } = await createPostgresBackend(dataSource);
    return investmentWorldOn(repos, wraps);
}

defineInvestmentConcurrencyScenarios("postgres", async () => ({
    world: await postgresWorld(),
    dispose: () => Promise.resolve(),
}));

const count = async (table: string): Promise<number> =>
    Number((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM ${table}`))[0].total);

void test("R4, R8, R11: un fallo tras guardar la cuenta y el aporte revierte todo en PostgreSQL", async () => {
    let failEvent = false;
    const injected = new Error("falla en el evento");
    const world = await postgresWorld({
        events: (inner) =>
            around(inner, {
                append: (target, event) =>
                    failEvent && event.type !== DomainEventType.INVESTMENT_CREATED
                        ? Promise.reject(injected)
                        : target.append(event),
            }),
    });
    const investment = await world.create(ctx(ADMIN_ID));
    const account = await world.accountFor(MEMBER_ID, 1000);
    const eventsBefore = await count("eventos_dominio");

    failEvent = true;
    await assert.rejects(
        world.contribute.execute({
            context: ctx(MEMBER_ID),
            investmentId: investment.id,
            accountId: account.id,
            amountInCents: 300,
        }),
        injected,
    );
    await assert.rejects(
        world.registerReturn.execute({ context: ctx(ADMIN_ID), investmentId: investment.id, amountInCents: 5 }),
        injected,
    );
    failEvent = false;

    assert.equal(await world.balanceOf(account), 1000);
    assert.equal((await world.repos.movementRepository.findByAccount(account.id)).length, 0);
    const stored = await world.repos.investmentRepository.findById(investment.id);
    assert.equal(stored?.investedAmount.amountInCents, 0);
    assert.equal(stored.totalReturn, 0);
    assert.equal(await count("aportes_inversion"), 0);
    assert.equal(await count("rendimientos_inversion"), 0);
    assert.equal(await count("eventos_dominio"), eventsBefore);
    assert.equal((await world.repos.investmentRepository.findByGroup(GROUP_ID)).length, 1);
});

void test("R8: las filas guardadas coinciden con el total de la inversion tras una rafaga mixta en PostgreSQL", async () => {
    const world = await postgresWorld();
    const investment = await world.create(ctx(ADMIN_ID));
    const account = await world.accountFor(MEMBER_ID, 600);
    await Promise.allSettled(
        Array.from({ length: 12 }, () =>
            world.contribute.execute({
                context: ctx(MEMBER_ID),
                investmentId: investment.id,
                accountId: account.id,
                amountInCents: 100,
            }),
        ),
    );
    const [row] = await dataSource.query<{ invertido: string; suma: string; saldo: string }[]>(
        `SELECT i.invertido_centavos AS invertido,
                (SELECT COALESCE(SUM(a.monto_centavos), 0) FROM aportes_inversion a WHERE a.inversion_id = i.id) AS suma,
                (SELECT balance_cents FROM accounts WHERE id = $2) AS saldo
         FROM inversiones i WHERE i.id = $1`,
        [investment.id, account.id],
    );
    assert.equal(row.invertido, "600");
    assert.equal(row.suma, "600");
    assert.equal(row.saldo, "0");
});
