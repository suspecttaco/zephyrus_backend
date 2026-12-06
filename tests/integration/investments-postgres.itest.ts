import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { Investment } from "../../src/domain/entities/investment.js";
import { InvestmentContributionRecord } from "../../src/domain/entities/investment-contribution-record.js";
import { InvestmentReturnRecord } from "../../src/domain/entities/investment-return-record.js";
import { ForeignKeyViolationError, PersistenceError } from "../../src/domain/errors.js";
import {
    toInvestmentContributionRow,
    toInvestmentReturnRow,
    toInvestmentRow,
} from "../../src/infrastructure/postgres/row-mappers.js";
import {
    investmentContributionSchema,
    investmentReturnSchema,
    investmentSchema,
} from "../../src/infrastructure/postgres/schemas/index.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { defineInvestmentContributionRepositoryContract } from "../contracts/investment-contribution-repository-contract.js";
import { defineInvestmentRepositoryContract } from "../contracts/investment-repository-contract.js";
import { defineInvestmentReturnRepositoryContract } from "../contracts/investment-return-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineInvestmentRepositoryContract("postgres", () => createPostgresBackend(dataSource));
defineInvestmentContributionRepositoryContract("postgres", () => createPostgresBackend(dataSource));
defineInvestmentReturnRepositoryContract("postgres", () => createPostgresBackend(dataSource));

function investmentRow(overrides: Record<string, unknown> = {}) {
    const investment = Investment.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        name: "Fondo",
        expectedReturn: 5,
        createdBy: DEMO_USER_ID,
    });
    return { ...toInvestmentRow(investment), ...overrides };
}

async function rejectionOf(operation: () => Promise<unknown>): Promise<unknown> {
    try {
        await operation();
    } catch (error) {
        return translatePersistenceError(error);
    }
    return assert.fail("la restriccion debia rechazar la fila");
}

async function constraintOf(operation: () => Promise<unknown>): Promise<string | null> {
    const error = await rejectionOf(operation);
    assert.ok(error instanceof PersistenceError);
    return (error.cause as { constraint: string | null }).constraint;
}

const insertInvestment = (overrides: Record<string, unknown>) => async () => {
    await createPostgresBackend(dataSource);
    return dataSource.getRepository(investmentSchema).insert(investmentRow(overrides));
};

void test("R13: CHECK de nombre, rendimiento esperado, estado e invertido rechazan filas invalidas", async () => {
    const cases: [string, Record<string, unknown>][] = [
        ["ck_inversiones_nombre", { nombre: "   " }],
        ["ck_inversiones_nombre", { nombre: "x".repeat(121) }],
        ["ck_inversiones_rendimiento_esperado", { rendimiento_esperado: 1000.01 }],
        ["ck_inversiones_rendimiento_esperado", { rendimiento_esperado: -0.01 }],
        ["ck_inversiones_estado", { estado: "OPEN" }],
        ["ck_inversiones_invertido", { invertido_centavos: -1 }],
    ];
    for (const [constraint, overrides] of cases) {
        assert.equal(await constraintOf(insertInvestment(overrides)), constraint, JSON.stringify(overrides));
    }
});

void test("R13: una fila con rendimiento esperado nulo, 0 o 1000 y rendimiento total negativo se acepta", async () => {
    await createPostgresBackend(dataSource);
    for (const rendimiento_esperado of [null, 0, 1000]) {
        await dataSource
            .getRepository(investmentSchema)
            .insert(investmentRow({ rendimiento_esperado, rendimiento_total_centavos: -500 }));
    }
    assert.equal(await dataSource.getRepository(investmentSchema).count(), 3);
});

void test("R13: claves foraneas a hogar y usuario inexistentes se traducen a ForeignKeyViolationError", async () => {
    for (const overrides of [{ grupo_id: randomUUID() }, { creado_por: randomUUID() }]) {
        const error = await rejectionOf(insertInvestment(overrides));
        assert.ok(error instanceof ForeignKeyViolationError, JSON.stringify(overrides));
    }
});

void test("R13: el aporte rechaza monto cero e inversion, usuario u hogar inexistentes", async () => {
    await createPostgresBackend(dataSource);
    const investment = investmentRow();
    await dataSource.getRepository(investmentSchema).insert(investment);
    const base = toInvestmentContributionRow(
        InvestmentContributionRecord.create({
            id: randomUUID(),
            investmentId: investment.id,
            groupId: DEMO_GROUP_ID,
            userId: OTHER_USER_ID,
            amountInCents: 10,
        }),
    );
    const insert = (overrides: Record<string, unknown>) => () =>
        dataSource.getRepository(investmentContributionSchema).insert({ ...base, id: randomUUID(), ...overrides });
    assert.equal(await constraintOf(insert({ monto_centavos: 0 })), "ck_aportes_inversion_monto");
    for (const overrides of [
        { inversion_id: randomUUID() },
        { usuario_id: randomUUID() },
        { grupo_id: randomUUID() },
    ]) {
        assert.ok((await rejectionOf(insert(overrides))) instanceof ForeignKeyViolationError);
    }
    await insert({})();
    assert.equal(await dataSource.getRepository(investmentContributionSchema).count(), 1);
});

void test("R13: el rendimiento rechaza monto cero y descripcion vacia o larga, y admite montos negativos", async () => {
    await createPostgresBackend(dataSource);
    const investment = investmentRow();
    await dataSource.getRepository(investmentSchema).insert(investment);
    const base = toInvestmentReturnRow(
        InvestmentReturnRecord.create({
            id: randomUUID(),
            investmentId: investment.id,
            groupId: DEMO_GROUP_ID,
            amountInCents: -10,
            description: null,
            registeredBy: DEMO_USER_ID,
        }),
    );
    const insert = (overrides: Record<string, unknown>) => () =>
        dataSource.getRepository(investmentReturnSchema).insert({ ...base, id: randomUUID(), ...overrides });
    assert.equal(await constraintOf(insert({ monto_centavos: 0 })), "ck_rendimientos_inversion_monto");
    assert.equal(await constraintOf(insert({ descripcion: "  " })), "ck_rendimientos_inversion_descripcion");
    assert.equal(await constraintOf(insert({ descripcion: "x".repeat(501) })), "ck_rendimientos_inversion_descripcion");
    for (const overrides of [
        { inversion_id: randomUUID() },
        { registrado_por: randomUUID() },
        { grupo_id: randomUUID() },
    ]) {
        assert.ok((await rejectionOf(insert(overrides))) instanceof ForeignKeyViolationError);
    }
    await insert({})();
    assert.equal(await dataSource.getRepository(investmentReturnSchema).count(), 1);
});

void test("R13: un hogar, usuario o inversion con registros no puede borrarse (RESTRICT)", async () => {
    await createPostgresBackend(dataSource);
    const investment = investmentRow();
    await dataSource.getRepository(investmentSchema).insert(investment);
    await dataSource.getRepository(investmentContributionSchema).insert(
        toInvestmentContributionRow(
            InvestmentContributionRecord.create({
                id: randomUUID(),
                investmentId: investment.id,
                groupId: DEMO_GROUP_ID,
                userId: OTHER_USER_ID,
                amountInCents: 10,
            }),
        ),
    );
    const targets: [string, string][] = [
        [`DELETE FROM grupos_hogar WHERE id = $1`, DEMO_GROUP_ID],
        [`DELETE FROM users WHERE id = $1`, OTHER_USER_ID],
        [`DELETE FROM inversiones WHERE id = $1`, investment.id],
    ];
    for (const [sql, target] of targets) {
        assert.ok((await rejectionOf(() => dataSource.query(sql, [target]))) instanceof ForeignKeyViolationError, sql);
    }
});
