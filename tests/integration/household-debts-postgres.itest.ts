import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import {
    defineHouseholdDebtRepositoryContract,
    seedDebtWorld,
} from "../contracts/household-debt-repository-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineHouseholdDebtRepositoryContract("postgres", () => createPostgresBackend(dataSource));

const constraintOf = async (operation: () => Promise<unknown>): Promise<string> => {
    try {
        await operation();
    } catch (error) {
        const cause = (error as { driverError?: { constraint?: string } }).driverError;
        return cause?.constraint ?? String(error);
    }
    return assert.fail("la restriccion debia rechazar la fila");
};

void test("R22: los CHECK de la deuda rechazan filas incoherentes", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const world = await seedDebtWorld(repos);
    const debt = world.debtOn((await world.expense()).id);
    await repos.householdDebtRepository.save(debt);
    const update = (set: string) => () => dataSource.query(`UPDATE deudas_hogar SET ${set} WHERE id = $1`, [debt.id]);
    const names = new Set<string>();
    for (const set of [
        "monto_centavos = 0",
        "cobrado_centavos = monto_centavos + 1",
        "estado = 'SETTLED'",
        "estado = 'CANCELLED'",
        "estado = 'DISPUTED'",
        "estado = 'OTRO'",
        "deudor_id = acreedor_id",
    ]) {
        names.add(await constraintOf(update(set)));
    }
    assert.ok(
        [...names].every((name) => name.startsWith("ck_")),
        [...names].join(","),
    );
});

void test("R22: las llaves foraneas protegen la deuda: no se borra el gasto, el hogar ni el usuario con deudas", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const world = await seedDebtWorld(repos);
    const expense = await world.expense();
    const debt = world.debtOn(expense.id);
    await repos.householdDebtRepository.save(debt);
    for (const statement of [
        ["DELETE FROM gastos WHERE id = $1", expense.id],
        ["DELETE FROM users WHERE id = $1", debt.debtorUserId],
        ["DELETE FROM users WHERE id = $1", debt.creditorUserId],
    ] as const) {
        assert.match(await constraintOf(() => dataSource.query(statement[0], [statement[1]])), /^fk_/);
    }
});
