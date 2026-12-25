import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { defineInstallmentConcurrencyScenarios } from "../contracts/installment-purchase-concurrency-contract.js";
import { OWNER_ID, around, ctx, installmentWorldOn } from "../support/installment-world.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function postgresWorld(wraps: Parameters<typeof installmentWorldOn>[1] = {}) {
    const { repos } = await createPostgresBackend(dataSource);
    return installmentWorldOn(repos, wraps);
}

defineInstallmentConcurrencyScenarios("postgres", async () => ({
    world: await postgresWorld(),
    dispose: () => Promise.resolve(),
}));

const count = async (table: string): Promise<number> =>
    Number((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM ${table}`))[0].total);

void test("R10: un fallo tras guardar la cuenta revierte movimiento, cuenta y compra en PostgreSQL", async () => {
    let fail = false;
    const injected = new Error("falla al guardar la compra");
    const world = await postgresWorld({
        purchases: (inner) =>
            around(inner, {
                save: (target, saved) =>
                    fail && saved.paidInstallments + saved.advancedInstallments > 0
                        ? Promise.reject(injected)
                        : target.save(saved),
            }),
    });
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { due: true });
    const movementsBefore = await count("movements");
    const eventsBefore = await count("eventos_dominio");

    fail = true;
    await assert.rejects(world.chargeDue(purchase.id), injected);
    await assert.rejects(world.advance(ctx(OWNER_ID), purchase.id, 2), injected);
    fail = false;

    assert.equal(await count("movements"), movementsBefore);
    assert.equal(await count("eventos_dominio"), eventsBefore);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents, 0);
    const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([stored?.paidInstallments, stored?.advancedInstallments, stored?.isActive], [0, 0, true]);
});

void test("R12: el cargo y el adelanto en PostgreSQL emiten un evento cada uno, como ultima escritura de la transaccion", async () => {
    const order: string[] = [];
    const world = await postgresWorld({
        movements: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    order.push("movement");
                    return target.save(saved);
                },
            }),
        events: (inner) =>
            around(inner, {
                append: (target, event) => {
                    order.push(event.type);
                    return target.append(event);
                },
            }),
    });
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { due: true });
    await world.chargeDue(purchase.id);
    await world.advance(ctx(OWNER_ID), purchase.id, 2);
    assert.deepEqual(order, [
        "movement",
        DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
        "movement",
        DomainEventType.INSTALLMENT_PURCHASE_ADVANCED,
    ]);
});
