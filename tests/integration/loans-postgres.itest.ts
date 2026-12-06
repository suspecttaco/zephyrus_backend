import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { Loan } from "../../src/domain/entities/loan.js";
import { LoanPayment } from "../../src/domain/entities/loan-payment.js";
import { ForeignKeyViolationError, PersistenceError } from "../../src/domain/errors.js";
import { toLoanPaymentRow, toLoanRow } from "../../src/infrastructure/postgres/row-mappers.js";
import { loanPaymentSchema, loanSchema } from "../../src/infrastructure/postgres/schemas/index.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { defineLoanPaymentRepositoryContract } from "../contracts/loan-payment-repository-contract.js";
import { defineLoanRepositoryContract } from "../contracts/loan-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineLoanRepositoryContract("postgres", () => createPostgresBackend(dataSource));
defineLoanPaymentRepositoryContract("postgres", () => createPostgresBackend(dataSource));

function loanRow(overrides: Record<string, unknown> = {}) {
    const loan = Loan.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        lenderId: DEMO_USER_ID,
        borrowerId: OTHER_USER_ID,
        loanedAmountInCents: 1000,
        description: "prestamo",
    });
    return { ...toLoanRow(loan), ...overrides };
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

const insertLoan = (overrides: Record<string, unknown>) => async () => {
    await createPostgresBackend(dataSource);
    return dataSource.getRepository(loanSchema).insert(loanRow(overrides));
};

void test("R11: CHECK de monto, partes, saldo, estado, liquidacion y descripcion rechazan filas invalidas", async () => {
    const paid = { estado: "PAID", saldo_centavos: 0, liquidado_en: new Date(), liquidado_por: DEMO_USER_ID };
    const cases: [string, Record<string, unknown>][] = [
        ["ck_prestamos_monto", { ...paid, monto_centavos: 0 }],
        ["ck_prestamos_partes", { prestatario_id: DEMO_USER_ID }],
        ["ck_prestamos_saldo", { saldo_centavos: 1001 }],
        ["ck_prestamos_estado", { estado: "OPEN" }],
        ["ck_prestamos_liquidacion", { estado: "PAID" }],
        ["ck_prestamos_liquidacion", { ...paid, saldo_centavos: 5 }],
        ["ck_prestamos_liquidacion", { liquidado_en: new Date() }],
        ["ck_prestamos_liquidacion", { ...paid, liquidado_por: null }],
        ["ck_prestamos_descripcion", { descripcion: "   " }],
        ["ck_prestamos_descripcion", { descripcion: "x".repeat(1001) }],
    ];
    // Con saldo negativo el CHECK de liquidacion (que exige saldo > 0 en ACTIVE) salta antes: PostgreSQL reporta uno solo.
    assert.equal(await constraintOf(insertLoan({ saldo_centavos: -1 })), "ck_prestamos_liquidacion");
    for (const [constraint, overrides] of cases) {
        assert.equal(await constraintOf(insertLoan(overrides)), constraint, JSON.stringify(overrides));
    }
});

void test("R11: una fila valida liquidada se acepta", async () => {
    await createPostgresBackend(dataSource);
    const paid = loanRow({ estado: "PAID", saldo_centavos: 0, liquidado_en: new Date(), liquidado_por: DEMO_USER_ID });
    await dataSource.getRepository(loanSchema).insert(paid);
    assert.equal(await dataSource.getRepository(loanSchema).count(), 1);
});

void test("R11: claves foraneas a hogar y usuarios inexistentes se traducen a ForeignKeyViolationError", async () => {
    for (const overrides of [
        { grupo_id: randomUUID() },
        { prestamista_id: randomUUID() },
        { creado_por: randomUUID() },
    ]) {
        const error = await rejectionOf(insertLoan(overrides));
        assert.ok(error instanceof ForeignKeyViolationError, JSON.stringify(overrides));
    }
});

void test("R11: el abono rechaza monto cero, saldo negativo y prestamo, usuario u hogar inexistentes", async () => {
    await createPostgresBackend(dataSource);
    const loan = loanRow();
    await dataSource.getRepository(loanSchema).insert(loan);
    const payment = LoanPayment.create({
        id: randomUUID(),
        loanId: loan.id,
        groupId: DEMO_GROUP_ID,
        amountInCents: 10,
        paidBy: OTHER_USER_ID,
        remainingAfterInCents: 990,
    });
    const base = toLoanPaymentRow(payment);
    const insert = (overrides: Record<string, unknown>) => () =>
        dataSource.getRepository(loanPaymentSchema).insert({ ...base, id: randomUUID(), ...overrides });
    assert.equal(await constraintOf(insert({ monto_centavos: 0 })), "ck_abonos_prestamo_monto");
    assert.equal(await constraintOf(insert({ saldo_posterior_centavos: -1 })), "ck_abonos_prestamo_saldo");
    for (const overrides of [{ prestamo_id: randomUUID() }, { pagado_por: randomUUID() }, { grupo_id: randomUUID() }]) {
        assert.ok((await rejectionOf(insert(overrides))) instanceof ForeignKeyViolationError);
    }
    await insert({})();
    assert.equal(await dataSource.getRepository(loanPaymentSchema).count(), 1);
});

void test("R11: un hogar o usuario con prestamos no puede borrarse (RESTRICT)", async () => {
    await createPostgresBackend(dataSource);
    await dataSource.getRepository(loanSchema).insert(loanRow());
    for (const sql of [`DELETE FROM grupos_hogar WHERE id = $1`, `DELETE FROM users WHERE id = $1`]) {
        const target = sql.includes("grupos_hogar") ? DEMO_GROUP_ID : OTHER_USER_ID;
        assert.ok((await rejectionOf(() => dataSource.query(sql, [target]))) instanceof ForeignKeyViolationError);
    }
});
