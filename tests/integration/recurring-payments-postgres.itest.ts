import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import type { CivilDate } from "../../src/domain/civil-date.js";
import { Account } from "../../src/domain/entities/account.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { AccountType, MovementCategory, MovementType, RecurringFrequency } from "../../src/domain/enums.js";
import { ForeignKeyViolationError, PersistenceError, UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { toMovementRow, toRecurringPaymentRow } from "../../src/infrastructure/postgres/row-mappers.js";
import { movementSchema, recurringPaymentSchema } from "../../src/infrastructure/postgres/schemas/index.js";
import { defineRecurringPaymentRepositoryContract } from "../contracts/recurring-payment-repository-contract.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineRecurringPaymentRepositoryContract("postgres", () => createPostgresBackend(dataSource));

const day = (year: number, month: number, date: number): CivilDate => ({ year, month, day: date });

async function seedAccount() {
    const { repos } = await createPostgresBackend(dataSource);
    const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Cuenta", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    return { repos, account };
}

function paymentRow(accountId: string, overrides: Record<string, unknown> = {}) {
    const payment = RecurringPayment.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Internet",
        amountInCents: 59900,
        frequency: RecurringFrequency.MONTHLY,
        payDay: 12,
        payMonth: null,
        startDate: day(2026, 12, 1),
        accountId,
        category: MovementCategory.UTILITIES,
        processingDays: 0,
        now: new Date("2026-12-01T10:00:00.000Z"),
    });
    return { ...toRecurringPaymentRow(payment), ...overrides };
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

void test("R15: los CHECK de dominios y de coherencia frecuencia/dia/mes rechazan filas invalidas", async () => {
    const { account } = await seedAccount();
    const cases: [string, Record<string, unknown>][] = [
        ["ck_pagos_recurrentes_name", { name: "   " }],
        ["ck_pagos_recurrentes_name", { name: "x".repeat(201) }],
        ["ck_pagos_recurrentes_amount", { amount_cents: 0 }],
        ["ck_pagos_recurrentes_frequency", { frequency: "DAILY" }],
        ["ck_pagos_recurrentes_pay_day", { pay_day: 32 }],
        ["ck_pagos_recurrentes_pay_day", { pay_day: 0 }],
        ["ck_pagos_recurrentes_weekly_day", { frequency: "WEEKLY", pay_day: 8 }],
        ["ck_pagos_recurrentes_pay_month", { frequency: "YEARLY", pay_month: null }],
        ["ck_pagos_recurrentes_pay_month", { frequency: "MONTHLY", pay_month: 3 }],
        ["ck_pagos_recurrentes_pay_month", { frequency: "YEARLY", pay_month: 13 }],
        ["ck_pagos_recurrentes_processing", { processing_days: 11 }],
        ["ck_pagos_recurrentes_processing", { processing_days: -1 }],
        ["ck_pagos_recurrentes_category", { category: "FOO" }],
        ["ck_pagos_recurrentes_updated", { updated_at: new Date("2026-11-01T00:00:00.000Z") }],
    ];
    for (const [constraint, overrides] of cases) {
        assert.equal(
            await constraintOf(() =>
                dataSource.getRepository(recurringPaymentSchema).insert(paymentRow(account.id, overrides)),
            ),
            constraint,
            JSON.stringify(overrides),
        );
    }
});

void test("R15: una fila valida semanal, mensual y anual se acepta", async () => {
    const { account } = await seedAccount();
    const repository = dataSource.getRepository(recurringPaymentSchema);
    await repository.insert(paymentRow(account.id, { frequency: "WEEKLY", pay_day: 7 }));
    await repository.insert(paymentRow(account.id));
    await repository.insert(paymentRow(account.id, { frequency: "YEARLY", pay_month: 2, pay_day: 29 }));
    assert.equal(await repository.count(), 3);
});

void test("R15: el dueno o la cuenta inexistentes y borrar una cuenta con pagos se restringen", async () => {
    const { account } = await seedAccount();
    const repository = dataSource.getRepository(recurringPaymentSchema);
    assert.ok(
        (await rejectionOf(() => repository.insert(paymentRow(account.id, { account_id: randomUUID() })))) instanceof
            ForeignKeyViolationError,
    );
    assert.ok(
        (await rejectionOf(() => repository.insert(paymentRow(account.id, { user_id: randomUUID() })))) instanceof
            ForeignKeyViolationError,
    );
    await repository.insert(paymentRow(account.id));
    const error = await rejectionOf(() => dataSource.query(`DELETE FROM "accounts" WHERE "id" = $1`, [account.id]));
    assert.ok(error instanceof ForeignKeyViolationError);
});

function movementRow(accountId: string, overrides: Record<string, unknown> = {}) {
    const movement = Movement.create({
        id: randomUUID(),
        accountId,
        type: MovementType.EXPENSE,
        amountInCents: 1000,
        description: "x",
    });
    return { ...toMovementRow(movement), ...overrides };
}

void test("R15: los CHECK de movimientos exigen vinculo completo, solo egresos y sin fecha de asiento en transferencias", async () => {
    const { repos, account } = await seedAccount();
    const other = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Otra", type: AccountType.DEBIT });
    await repos.accountRepository.save(other);
    const paymentId = paymentRow(account.id).id;
    await dataSource.getRepository(recurringPaymentSchema).insert(paymentRow(account.id, { id: paymentId }));
    const repository = dataSource.getRepository(movementSchema);

    assert.equal(
        await constraintOf(() => repository.insert(movementRow(account.id, { recurring_payment_id: paymentId }))),
        "ck_movements_recurring_link",
    );
    assert.equal(
        await constraintOf(() => repository.insert(movementRow(account.id, { occurrence_date: "2026-12-12" }))),
        "ck_movements_recurring_link",
    );
    assert.equal(
        await constraintOf(() =>
            repository.insert(
                movementRow(account.id, {
                    type: "INCOME",
                    recurring_payment_id: paymentId,
                    occurrence_date: "2026-12-12",
                }),
            ),
        ),
        "ck_movements_recurring_expense",
    );
    assert.equal(
        await constraintOf(() =>
            repository.insert(
                movementRow(account.id, {
                    type: "TRANSFER",
                    destination_account_id: other.id,
                    posted_date: "2026-12-12",
                }),
            ),
        ),
        "ck_movements_posted_date",
    );
    await repository.insert(movementRow(account.id, { type: "INCOME", posted_date: "2026-12-12" }));
    await repository.insert(
        movementRow(account.id, { recurring_payment_id: paymentId, occurrence_date: "2026-12-12" }),
    );
});

void test("R12: el indice unico parcial rechaza la misma ocurrencia dos veces y admite varias sin vinculo", async () => {
    const { account } = await seedAccount();
    const payment = paymentRow(account.id);
    await dataSource.getRepository(recurringPaymentSchema).insert(payment);
    const repository = dataSource.getRepository(movementSchema);
    const linked = { recurring_payment_id: payment.id, occurrence_date: "2026-12-12" };
    await repository.insert(movementRow(account.id, linked));
    const error = await rejectionOf(() => repository.insert(movementRow(account.id, linked)));
    assert.ok(error instanceof UniqueConstraintViolationError);
    assert.equal(
        await constraintOf(() => repository.insert(movementRow(account.id, linked))),
        "uq_movements_recurring_occurrence",
    );
    await repository.insert(movementRow(account.id, { ...linked, occurrence_date: "2027-01-12" }));
    await repository.insert(movementRow(account.id));
    await repository.insert(movementRow(account.id));
});

void test("R15: la fecha civil de asiento y de ocurrencia hace ida y vuelta sin desfase en los extremos del ano", async () => {
    const { repos, account } = await seedAccount();
    const payment = RecurringPayment.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Seguro",
        amountInCents: 100,
        frequency: RecurringFrequency.MONTHLY,
        payDay: 31,
        payMonth: null,
        startDate: day(2026, 1, 1),
        accountId: account.id,
        category: null,
        processingDays: 0,
    });
    await repos.recurringPaymentRepository.save(payment);
    for (const [posted, occurrence] of [
        [day(2027, 1, 1), day(2026, 12, 31)],
        [day(2026, 3, 8), day(2026, 3, 8)],
        [day(2028, 2, 29), day(2028, 2, 29)],
    ]) {
        const movement = Movement.create({
            id: randomUUID(),
            accountId: account.id,
            type: MovementType.EXPENSE,
            amountInCents: 100,
            description: "x",
            postedDate: posted,
            recurringPaymentId: payment.id,
            occurrenceDate: occurrence,
        });
        await repos.movementRepository.save(movement);
        const found = await repos.movementRepository.findById(movement.id);
        assert.deepEqual(found?.postedDate, posted);
        assert.deepEqual(found.occurrenceDate, occurrence);
    }
});

void test("R15: la consulta por usuario usa ix_pagos_recurrentes_user_id y la de ocurrencias el unico parcial", async () => {
    const { repos, account } = await seedAccount();
    const payment = RecurringPayment.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Agua",
        amountInCents: 100,
        frequency: RecurringFrequency.MONTHLY,
        payDay: 5,
        payMonth: null,
        startDate: day(2026, 1, 1),
        accountId: account.id,
        category: null,
        processingDays: 0,
    });
    await repos.recurringPaymentRepository.save(payment);
    const plan = await dataSource.transaction(async (manager) => {
        await manager.query("SET LOCAL enable_seqscan = off");
        const byUser = await manager.query<Record<string, string>[]>(
            `EXPLAIN SELECT * FROM "pagos_recurrentes" WHERE "user_id" = $1 ORDER BY "name", "id"`,
            [DEMO_USER_ID],
        );
        const byOccurrence = await manager.query<Record<string, string>[]>(
            `EXPLAIN SELECT * FROM "movements" WHERE "recurring_payment_id" = ANY($1) AND "occurrence_date" >= $2 AND "occurrence_date" < $3`,
            [[payment.id], "2026-12-01", "2027-01-01"],
        );
        return {
            byUser: byUser.map((row) => row["QUERY PLAN"]).join("\n"),
            byOccurrence: byOccurrence.map((row) => row["QUERY PLAN"]).join("\n"),
        };
    });
    assert.match(plan.byUser, /ix_pagos_recurrentes_user_id/);
    assert.match(plan.byOccurrence, /uq_movements_recurring_occurrence/);
});
