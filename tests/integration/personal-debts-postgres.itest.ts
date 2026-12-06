import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { PersonalDebtPaymentExceedsBalanceError } from "../../src/domain/errors.js";
import { definePersonalDebtRepositoryContract, seedWorld } from "../contracts/personal-debt-repository-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

definePersonalDebtRepositoryContract("postgres", () => createPostgresBackend(dataSource));

const constraintOf = async (operation: () => Promise<unknown>): Promise<string> => {
    try {
        await operation();
    } catch (error) {
        const cause = (error as { driverError?: { constraint?: string } }).driverError;
        return cause?.constraint ?? String(error);
    }
    return assert.fail("la restriccion debia rechazar la fila");
};

void test("R23: los CHECK de la deuda y del movimiento rechazan filas incoherentes", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const world = await seedWorld(repos);
    const movement = await world.expense();
    const debt = world.debtOn(movement.id);
    await repos.personalDebtRepository.save(debt);
    const update = (set: string) => () =>
        dataSource.query(`UPDATE deudas_personales SET ${set} WHERE id = $1`, [debt.id]);
    const names = new Set<string>();
    for (const set of [
        "monto_centavos = 0",
        "cobrado_centavos = monto_centavos + 1",
        "estado = 'SETTLED'",
        "estado = 'CANCELLED'",
        "origen = 'INSTALLMENT_PURCHASE'",
    ]) {
        names.add(await constraintOf(update(set)));
    }
    assert.ok(
        [...names].every((name) => name.startsWith("ck_")),
        [...names].join(","),
    );
    assert.ok(PersonalDebtPaymentExceedsBalanceError);
});
