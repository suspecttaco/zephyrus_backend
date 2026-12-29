import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import type { DataSource, EntitySchema } from "typeorm";
import { Budget } from "../../src/domain/entities/budget.js";
import { Account } from "../../src/domain/entities/account.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { HouseholdInvitation } from "../../src/domain/entities/household-invitation.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, GroupRole, MovementCategory, MovementType } from "../../src/domain/enums.js";
import type { DomainError } from "../../src/domain/errors.js";
import {
    DataIntegrityError,
    ForeignKeyViolationError,
    PersistenceError,
    UniqueConstraintViolationError,
} from "../../src/domain/errors.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import {
    toAccountRow,
    toBudgetRow,
    toExpenseCategoryRow,
    toExpenseRow,
    toGroupRow,
    toMembershipRow,
    toMovementRow,
    toParticipationRow,
    toPurchaseRow,
    toSettlementRow,
    toUserRow,
} from "../../src/infrastructure/postgres/row-mappers.js";
import {
    accountSchema,
    budgetSchema,
    expenseCategorySchema,
    expenseParticipationSchema,
    expenseSchema,
    groupMembershipSchema,
    groupSchema,
    installmentPurchaseSchema,
    movementSchema,
    settlementSchema,
    userSchema,
} from "../../src/infrastructure/postgres/schemas/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    repos = (await createPostgresBackend(dataSource)).repos as typeof repos;
});

async function expectDomainError(
    operation: Promise<unknown>,
    type: new (...args: never[]) => DomainError,
    constraint?: string,
): Promise<DomainError> {
    try {
        await operation;
    } catch (error) {
        assert.ok(error instanceof type, `expected ${type.name}, got ${inspect(error)}`);
        assert.equal(error.constructor, type);
        if (constraint !== undefined) {
            assert.equal((error as { cause?: { constraint?: string } }).cause?.constraint, constraint);
        }
        return error;
    }
    throw new assert.AssertionError({ message: `expected ${type.name} but nothing was thrown` });
}

async function insertRaw(schema: EntitySchema<never>, row: object): Promise<void> {
    try {
        await dataSource.getRepository(schema).insert(row as never);
    } catch (error) {
        throw translatePersistenceError(error);
    }
}

function debitAccount(id = randomUUID()): Account {
    return Account.create({ id, userId: DEMO_USER_ID, name: "Débito", type: AccountType.DEBIT });
}

function expense(accountId: string, description = "gasto"): Movement {
    return Movement.create({
        id: randomUUID(),
        accountId,
        type: MovementType.EXPENSE,
        amountInCents: 100,
        category: MovementCategory.OTHER,
        description,
    });
}

function purchaseFor(accountId: string): InstallmentPurchase {
    return InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: "compra",
        totalAmountInCents: 1200,
        totalInstallments: 12,
        monthlyPaymentInCents: 100,
    });
}

void test("cuenta con usuario inexistente viola fk_accounts_user", async () => {
    const orphan = Account.create({ id: randomUUID(), userId: randomUUID(), name: "x", type: AccountType.CASH });
    await expectDomainError(repos.accountRepository.save(orphan), ForeignKeyViolationError, "fk_accounts_user");
});

void test("movimiento con cuenta, destino o compra inexistentes viola su FK", async () => {
    const account = debitAccount();
    await repos.accountRepository.save(account);
    await expectDomainError(
        repos.movementRepository.save(expense(randomUUID())),
        ForeignKeyViolationError,
        "fk_movements_account",
    );
    const transfer = Movement.create({
        id: randomUUID(),
        accountId: account.id,
        destinationAccountId: randomUUID(),
        type: MovementType.TRANSFER,
        amountInCents: 5,
        description: "t",
    });
    await expectDomainError(
        repos.movementRepository.save(transfer),
        ForeignKeyViolationError,
        "fk_movements_destination_account",
    );
    const withPurchase = Movement.create({
        id: randomUUID(),
        accountId: account.id,
        type: MovementType.EXPENSE,
        amountInCents: 5,
        description: "m",
        installmentPurchaseId: randomUUID(),
    });
    await expectDomainError(
        repos.movementRepository.save(withPurchase),
        ForeignKeyViolationError,
        "fk_movements_installment_purchase",
    );
});

void test("compra con cuenta inexistente viola fk_installment_purchases_account", async () => {
    await expectDomainError(
        repos.installmentPurchaseRepository.save(purchaseFor(randomUUID())),
        ForeignKeyViolationError,
        "fk_installment_purchases_account",
    );
});

void test("borrar un padre referenciado viola la FK (ON DELETE RESTRICT)", async () => {
    const account = debitAccount();
    await repos.accountRepository.save(account);
    await repos.movementRepository.save(expense(account.id));
    await expectDomainError(
        repos.accountRepository.delete(account.id),
        ForeignKeyViolationError,
        "fk_movements_account",
    );
    assert.ok(await repos.accountRepository.findById(account.id));

    await expectDomainError(
        dataSource
            .getRepository(userSchema)
            .delete({ id: DEMO_USER_ID })
            .catch((error: unknown) => {
                throw translatePersistenceError(error);
            }),
        ForeignKeyViolationError,
        "fk_accounts_user",
    );
});

void test("correo duplicado viola uq_users_email y la causa no contiene valores", async () => {
    const duplicate = User.create({
        id: randomUUID(),
        email: "other@example.test",
        passwordHash: "PASSWORDSENTINEL",
        name: "Dup",
    });
    const error = await expectDomainError(
        repos.userRepository.save(duplicate),
        UniqueConstraintViolationError,
        "uq_users_email",
    );
    assert.deepEqual(error.cause, { sqlState: "23505", constraint: "uq_users_email", table: "users" });
    const printed = inspect(error, { depth: 10 });
    assert.ok(!printed.includes("PASSWORDSENTINEL"));
    assert.ok(!printed.includes("other@example.test"));
    assert.ok(!printed.includes("INSERT"));
});

type RawCase = [constraint: string, table: EntitySchema<never>, mutate: () => object];

async function parentIds() {
    const account = debitAccount();
    const credit = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Crédito",
        type: AccountType.CREDIT,
        creditLimitInCents: 1000,
    });
    await repos.accountRepository.save(account);
    await repos.accountRepository.save(credit);
    return { account, credit };
}

void test("cada CHECK rechaza un estado imposible con DataIntegrityError", async () => {
    const { account, credit } = await parentIds();
    const accountRow = toAccountRow(debitAccount());
    const creditRow = toAccountRow(
        Account.create({
            id: randomUUID(),
            userId: DEMO_USER_ID,
            name: "c",
            type: AccountType.CREDIT,
            creditLimitInCents: 1000,
            cutOffDay: 5,
        }),
    );
    const movementRow = toMovementRow(expense(account.id));
    const transferRow = toMovementRow(
        Movement.create({
            id: randomUUID(),
            accountId: account.id,
            destinationAccountId: credit.id,
            type: MovementType.TRANSFER,
            amountInCents: 1,
            description: "t",
        }),
    );
    const purchaseRow = toPurchaseRow(purchaseFor(account.id));
    const userRow = toUserRow(
        User.create({ id: randomUUID(), email: "new@example.test", passwordHash: "h", name: "n" }),
    );

    const cases: RawCase[] = [
        ["ck_users_email_normalized", userSchema as never, () => ({ ...userRow, email: "UPPER@example.test" })],
        ["ck_users_role", userSchema as never, () => ({ ...userRow, role: "ROOT" })],
        ["ck_accounts_type", accountSchema as never, () => ({ ...accountRow, type: "WEIRD" })],
        ["ck_accounts_credit_limit", accountSchema as never, () => ({ ...accountRow, credit_limit_cents: 500 })],
        ["ck_accounts_credit_limit", accountSchema as never, () => ({ ...creditRow, credit_limit_cents: null })],
        ["ck_accounts_credit_limit", accountSchema as never, () => ({ ...creditRow, credit_limit_cents: 0 })],
        ["ck_accounts_cut_off_day", accountSchema as never, () => ({ ...accountRow, cut_off_day: 32 })],
        ["ck_accounts_payment_due_days", accountSchema as never, () => ({ ...creditRow, payment_due_days: 0 })],
        ["ck_accounts_payment_due_days", accountSchema as never, () => ({ ...creditRow, payment_due_days: 29 })],
        [
            "ck_accounts_payment_due_credit_cutoff",
            accountSchema as never,
            () => ({ ...accountRow, cut_off_day: 10, payment_due_days: 5 }),
        ],
        [
            "ck_accounts_payment_due_credit_cutoff",
            accountSchema as never,
            () => ({ ...creditRow, cut_off_day: null, payment_due_days: 5 }),
        ],
        ["ck_accounts_balance", accountSchema as never, () => ({ ...accountRow, balance_cents: -1 })],
        [
            "ck_accounts_installment_reserved",
            accountSchema as never,
            () => ({ ...creditRow, installment_reserved_cents: -1 }),
        ],
        [
            "ck_accounts_installment_reserved_credit",
            accountSchema as never,
            () => ({ ...accountRow, installment_reserved_cents: 1 }),
        ],
        [
            "ck_accounts_purchase_cycle",
            accountSchema as never,
            () => ({ ...creditRow, cut_off_day_purchase_cycle: "LATER" }),
        ],
        [
            "ck_accounts_purchase_cycle_credit",
            accountSchema as never,
            () => ({ ...accountRow, cut_off_day_purchase_cycle: "NEXT" }),
        ],
        [
            "ck_accounts_purchase_cycle_closing",
            accountSchema as never,
            () => ({ ...creditRow, cut_off_day: null, cut_off_day_purchase_cycle: "CLOSING" }),
        ],
        [
            "ck_installment_purchases_charge_day",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, charge_day: 0 }),
        ],
        [
            "ck_installment_purchases_charge_day",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, charge_day: 32 }),
        ],
        ["ck_movements_installment_number", movementSchema as never, () => ({ ...movementRow, installment_number: 1 })],
        ["ck_movements_type", movementSchema as never, () => ({ ...movementRow, type: "WEIRD" })],
        ["ck_movements_category", movementSchema as never, () => ({ ...movementRow, category: "WEIRD" })],
        ["ck_movements_amount", movementSchema as never, () => ({ ...movementRow, amount_cents: 0 })],
        [
            "ck_movements_transfer",
            movementSchema as never,
            () => ({ ...movementRow, destination_account_id: credit.id }),
        ],
        ["ck_movements_transfer", movementSchema as never, () => ({ ...transferRow, destination_account_id: null })],
        [
            "ck_movements_transfer_accounts",
            movementSchema as never,
            () => ({ ...transferRow, destination_account_id: account.id }),
        ],
        [
            "ck_movements_transfer_category",
            movementSchema as never,
            () => ({ ...transferRow, category: MovementCategory.OTHER }),
        ],
        [
            "ck_installment_purchases_total_installments",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, total_installments: 0, paid_installments: 0 }),
        ],
        [
            "ck_installment_purchases_monthly_payment",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, monthly_payment_cents: 0 }),
        ],
        [
            "ck_installment_purchases_paid",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, paid_installments: -1 }),
        ],
        [
            "ck_installment_purchases_advanced",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, advanced_installments: -1 }),
        ],
        [
            "ck_installment_purchases_partial_nonneg",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, partial_paid_cents: -1 }),
        ],
        [
            "ck_installment_purchases_partial_lt_monthly",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, partial_paid_cents: purchaseRow.monthly_payment_cents }),
        ],
        [
            "ck_installment_purchases_progress",
            installmentPurchaseSchema as never,
            () => ({ ...purchaseRow, paid_installments: 8, advanced_installments: 5 }),
        ],
    ];

    for (const [constraint, table, mutate] of cases) {
        await expectDomainError(insertRaw(table, mutate()), DataIntegrityError, constraint);
    }
});

void test("una columna NOT NULL vacía se traduce a DataIntegrityError", async () => {
    const row = toAccountRow(debitAccount());
    await expectDomainError(insertRaw(accountSchema as never, { ...row, name: null }), DataIntegrityError);
});

void test("texto con \\u0000 se rechaza con DataIntegrityError", async () => {
    const account = debitAccount();
    await repos.accountRepository.save(account);
    await expectDomainError(repos.movementRepository.save(expense(account.id, "a\u0000b")), DataIntegrityError);
});

void test("un importe fuera del rango seguro se rechaza al escribir con DataIntegrityError", async () => {
    const huge = Account.restore({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "grande",
        type: AccountType.CASH,
        balance: Money.fromCents(2 ** 53),
        creditLimit: null,
        cutOffDay: null,
        createdAt: new Date(),
    });
    await expectDomainError(repos.accountRepository.save(huge), DataIntegrityError);
    assert.equal(await repos.accountRepository.findById(huge.id), null);
});

void test("un bigint almacenado fuera del rango seguro se lee como PersistenceError genérico", async () => {
    const account = debitAccount();
    await repos.accountRepository.save(account);
    await dataSource.query("UPDATE accounts SET balance_cents = $1 WHERE id = $2", ["9007199254740993", account.id]);
    await expectDomainError(repos.accountRepository.findById(account.id), PersistenceError);
});

void test("una fila que no puede rehidratarse se lee como PersistenceError y no como error de dominio", async () => {
    await dataSource.query("UPDATE users SET email = $1 WHERE id = $2", ["not-an-email", DEMO_USER_ID]);
    await expectDomainError(repos.userRepository.findById(DEMO_USER_ID), PersistenceError);
});

function newGroup(createdBy = DEMO_USER_ID): Group {
    return Group.create({ id: randomUUID(), name: "Hogar", createdBy });
}

function newExpense(overrides: Partial<{ groupId: string; paidBy: string; categoryId: string }> = {}): Expense {
    return Expense.create({
        id: randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: overrides.paidBy ?? DEMO_USER_ID,
        categoryId: overrides.categoryId ?? FIXTURE_CATEGORY_ID,
        description: "Súper",
        amountInCents: 1_000,
    });
}

function newParticipation(expenseId: string, userId = OTHER_USER_ID): ExpenseParticipation {
    return ExpenseParticipation.create({ id: randomUUID(), expenseId, userId, amountInCents: 500 });
}

function newSettlement(groupId = DEMO_GROUP_ID): SettlementPayment {
    return SettlementPayment.create({
        id: randomUUID(),
        groupId,
        fromUserId: OTHER_USER_ID,
        toUserId: DEMO_USER_ID,
        amountInCents: 300,
    });
}

const LONG_AGO = new Date("2000-01-01T00:00:00.000Z");

void test("cada clave foránea de las tablas de grupos rechaza un padre inexistente", async () => {
    const unknown = randomUUID();
    const orphanGroup = newGroup(unknown);
    await expectDomainError(
        repos.groupRepository.save(orphanGroup),
        ForeignKeyViolationError,
        "fk_grupos_hogar_creador",
    );

    await expectDomainError(
        repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: unknown, userId: DEMO_USER_ID, role: GroupRole.MEMBER }),
        ),
        ForeignKeyViolationError,
        "fk_miembros_grupo_grupo",
    );
    await expectDomainError(
        repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: DEMO_GROUP_ID, userId: unknown, role: GroupRole.MEMBER }),
        ),
        ForeignKeyViolationError,
        "fk_miembros_grupo_usuario",
    );

    await expectDomainError(
        repos.expenseRepository.save(newExpense({ groupId: unknown })),
        ForeignKeyViolationError,
        "fk_gastos_grupo",
    );
    await expectDomainError(
        repos.expenseRepository.save(newExpense({ paidBy: unknown })),
        ForeignKeyViolationError,
        "fk_gastos_pagador",
    );
    await expectDomainError(
        repos.expenseRepository.save(newExpense({ categoryId: unknown })),
        ForeignKeyViolationError,
        "fk_gastos_categoria",
    );

    await expectDomainError(
        repos.expenseParticipationRepository.save(newParticipation(unknown)),
        ForeignKeyViolationError,
        "fk_participaciones_gasto_gasto",
    );
    const expense = newExpense();
    await repos.expenseRepository.save(expense);
    await expectDomainError(
        repos.expenseParticipationRepository.save(newParticipation(expense.id, unknown)),
        ForeignKeyViolationError,
        "fk_participaciones_gasto_usuario",
    );

    await expectDomainError(
        repos.settlementRepository.save(newSettlement(unknown)),
        ForeignKeyViolationError,
        "fk_liquidaciones_grupo",
    );
    await expectDomainError(
        repos.settlementRepository.save(
            SettlementPayment.create({
                id: randomUUID(),
                groupId: DEMO_GROUP_ID,
                fromUserId: unknown,
                toUserId: DEMO_USER_ID,
                amountInCents: 1,
            }),
        ),
        ForeignKeyViolationError,
        "fk_liquidaciones_de_usuario",
    );
    await expectDomainError(
        repos.settlementRepository.save(
            SettlementPayment.create({
                id: randomUUID(),
                groupId: DEMO_GROUP_ID,
                fromUserId: DEMO_USER_ID,
                toUserId: unknown,
                amountInCents: 1,
            }),
        ),
        ForeignKeyViolationError,
        "fk_liquidaciones_para_usuario",
    );
});

function rawDelete(schema: EntitySchema<never>, criteria: object): Promise<unknown> {
    return dataSource
        .getRepository(schema)
        .delete(criteria as never)
        .catch((error: unknown) => {
            throw translatePersistenceError(error);
        });
}

void test("borrar un hogar con miembros, gastos o liquidaciones viola su FK y borrar uno vacío funciona", async () => {
    await expectDomainError(
        rawDelete(groupSchema as never, { id: DEMO_GROUP_ID }),
        ForeignKeyViolationError,
        "fk_miembros_grupo_grupo",
    );
    await repos.groupMembershipRepository.remove(DEMO_GROUP_ID, DEMO_USER_ID);
    await repos.groupMembershipRepository.remove(DEMO_GROUP_ID, OTHER_USER_ID);

    await repos.expenseRepository.save(newExpense());
    await expectDomainError(
        rawDelete(groupSchema as never, { id: DEMO_GROUP_ID }),
        ForeignKeyViolationError,
        "fk_gastos_grupo",
    );
    const settlementOnly = newGroup();
    await repos.groupRepository.save(settlementOnly);
    await repos.settlementRepository.save(newSettlement(settlementOnly.id));
    await expectDomainError(
        rawDelete(groupSchema as never, { id: settlementOnly.id }),
        ForeignKeyViolationError,
        "fk_liquidaciones_grupo",
    );

    const empty = newGroup();
    await repos.groupRepository.save(empty);
    await rawDelete(groupSchema as never, { id: empty.id });
    assert.equal(await repos.groupRepository.findById(empty.id), null);
});

void test("borrar una categoría con gastos o un gasto con participaciones viola su FK", async () => {
    const expense = newExpense();
    await repos.expenseRepository.save(expense);
    await expectDomainError(
        repos.expenseCategoryRepository.delete(FIXTURE_CATEGORY_ID),
        ForeignKeyViolationError,
        "fk_gastos_categoria",
    );
    await repos.expenseParticipationRepository.save(newParticipation(expense.id));
    await expectDomainError(
        rawDelete(expenseSchema as never, { id: expense.id }),
        ForeignKeyViolationError,
        "fk_participaciones_gasto_gasto",
    );
    assert.ok(await repos.expenseCategoryRepository.findById(FIXTURE_CATEGORY_ID));
    assert.ok(await repos.expenseRepository.findById(expense.id));
});

void test("borrar un usuario referenciado por cualquier tabla viola la FK correspondiente", async () => {
    const lone = User.create({ id: randomUUID(), email: "lone@example.test", passwordHash: "x", name: "L" });
    await repos.userRepository.save(lone);
    const references: [string, () => Promise<void>][] = [
        ["fk_grupos_hogar_creador", () => repos.groupRepository.save(newGroup(lone.id))],
        [
            "fk_miembros_grupo_usuario",
            () =>
                repos.groupMembershipRepository.save(
                    new GroupMembership({ groupId: DEMO_GROUP_ID, userId: lone.id, role: GroupRole.READER }),
                ),
        ],
        ["fk_gastos_pagador", () => repos.expenseRepository.save(newExpense({ paidBy: lone.id }))],
        [
            "fk_liquidaciones_de_usuario",
            async () =>
                repos.settlementRepository.save(
                    SettlementPayment.create({
                        id: randomUUID(),
                        groupId: DEMO_GROUP_ID,
                        fromUserId: lone.id,
                        toUserId: DEMO_USER_ID,
                        amountInCents: 1,
                    }),
                ),
        ],
        [
            "fk_liquidaciones_para_usuario",
            async () =>
                repos.settlementRepository.save(
                    SettlementPayment.create({
                        id: randomUUID(),
                        groupId: DEMO_GROUP_ID,
                        fromUserId: DEMO_USER_ID,
                        toUserId: lone.id,
                        amountInCents: 1,
                    }),
                ),
        ],
        [
            "fk_solicitudes_gasto_usuario",
            async () => {
                const expense = newExpense();
                await repos.expenseRepository.save(expense);
                await repos.expenseRequestRepository.save({
                    userId: lone.id,
                    key: "clave-gasto-0001",
                    fingerprint: "x",
                    expenseId: expense.id,
                    createdAt: new Date(),
                });
            },
        ],
    ];
    for (const [constraint, reference] of references) {
        await repos.userRepository.delete(lone.id);
        await repos.userRepository.save(lone);
        await reference();
        await expectDomainError(repos.userRepository.delete(lone.id), ForeignKeyViolationError, constraint);
        assert.ok(await repos.userRepository.findById(lone.id), constraint);
        await dataSource.query(
            `TRUNCATE TABLE cobros_deuda_hogar, deudas_hogar, notificaciones, liquidacion_historial, liquidaciones, participaciones_gasto, solicitudes_gasto, gastos, miembros_grupo RESTART IDENTITY`,
        );
        await dataSource.query(`DELETE FROM grupos_hogar WHERE creado_por = $1`, [lone.id]);
        await repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: DEMO_GROUP_ID, userId: DEMO_USER_ID, role: GroupRole.GROUP_ADMIN }),
        );
    }

    const expense = newExpense();
    await repos.expenseRepository.save(expense);
    await repos.expenseParticipationRepository.save(newParticipation(expense.id, lone.id));
    await expectDomainError(
        repos.userRepository.delete(lone.id),
        ForeignKeyViolationError,
        "fk_participaciones_gasto_usuario",
    );
});

void test("N100 R23: una invitación exige hogar, creador y usuario existentes y los protege del borrado", async () => {
    const unknown = randomUUID();
    const invitation = (overrides: Partial<{ groupId: string; createdBy: string }> = {}) =>
        HouseholdInvitation.issue({
            id: randomUUID(),
            groupId: overrides.groupId ?? DEMO_GROUP_ID,
            createdBy: overrides.createdBy ?? DEMO_USER_ID,
            role: GroupRole.MEMBER,
            codeHash: randomUUID().replaceAll("-", "").repeat(2),
            now: new Date(),
        });
    await expectDomainError(
        repos.householdInvitationRepository.insert(invitation({ groupId: unknown })),
        ForeignKeyViolationError,
        "fk_invitaciones_hogar_grupo",
    );
    await expectDomainError(
        repos.householdInvitationRepository.insert(invitation({ createdBy: unknown })),
        ForeignKeyViolationError,
        "fk_invitaciones_hogar_creador",
    );
    const pending = invitation();
    await repos.householdInvitationRepository.insert(pending);
    await expectDomainError(
        repos.householdInvitationRepository.save(pending.use(unknown, new Date())),
        ForeignKeyViolationError,
        "fk_invitaciones_hogar_usuario",
    );
    await assert.rejects(
        dataSource.query(`UPDATE invitaciones_hogar SET rol = 'GROUP_ADMIN'`),
        /ck_invitaciones_hogar_rol/,
    );
    await assert.rejects(dataSource.query(`DELETE FROM grupos_hogar WHERE id = $1`, [DEMO_GROUP_ID]), /violates/);
});

function newBudget(overrides: Partial<{ groupId: string; categoryId: string; createdBy: string }> = {}): Budget {
    return Budget.create({
        id: randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        categoryId: overrides.categoryId ?? FIXTURE_CATEGORY_ID,
        createdBy: overrides.createdBy ?? DEMO_USER_ID,
        limitAmountInCents: 1000,
        periodStart: new Date("2026-11-01T06:00:00Z"),
        periodEnd: new Date("2026-12-01T06:00:00Z"),
    });
}

void test("un presupuesto exige hogar, categoría y autor existentes y protege a los tres de su borrado", async () => {
    const unknown = randomUUID();
    await expectDomainError(
        repos.budgetRepository.save(newBudget({ groupId: unknown })),
        ForeignKeyViolationError,
        "fk_presupuestos_grupo",
    );
    await expectDomainError(
        repos.budgetRepository.save(newBudget({ categoryId: unknown })),
        ForeignKeyViolationError,
        "fk_presupuestos_categoria",
    );
    await expectDomainError(
        repos.budgetRepository.save(newBudget({ createdBy: unknown })),
        ForeignKeyViolationError,
        "fk_presupuestos_creador",
    );
    await repos.budgetRepository.save(newBudget());
    await expectDomainError(
        repos.expenseCategoryRepository.delete(FIXTURE_CATEGORY_ID),
        ForeignKeyViolationError,
        "fk_presupuestos_categoria",
    );
    const memberless = newGroup();
    await repos.groupRepository.save(memberless);
    await repos.budgetRepository.save(newBudget({ groupId: memberless.id }));
    await expectDomainError(
        rawDelete(groupSchema as never, { id: memberless.id }),
        ForeignKeyViolationError,
        "fk_presupuestos_grupo",
    );
});

void test("un saldo cruzado exige hogar y usuarios existentes, ordena el par con un CHECK y protege a los tres del borrado", async () => {
    const unknown = randomUUID();
    const delta = (debtor: string, creditor: string) => [pairOf(debtor, creditor, Money.fromCents(100))];
    await expectDomainError(
        repos.crossBalanceRepository.applyDeltas(unknown, delta(DEMO_USER_ID, OTHER_USER_ID)),
        ForeignKeyViolationError,
        "fk_saldos_cruzados_grupo",
    );
    const [low, high] = [DEMO_USER_ID, OTHER_USER_ID].sort();
    await expectDomainError(
        repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, delta(low, unknown)),
        ForeignKeyViolationError,
    );
    await expectDomainError(
        repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, delta(unknown, high)),
        ForeignKeyViolationError,
    );

    const [first, second] = [randomUUID(), randomUUID()].sort();
    for (const [index, id] of [first, second].entries()) {
        await repos.userRepository.save(
            User.create({
                id,
                email: `saldo${String(index)}@example.test`,
                passwordHash: "x",
                name: `S${String(index)}`,
            }),
        );
    }
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, delta(first, second));
    await expectDomainError(
        repos.userRepository.delete(first),
        ForeignKeyViolationError,
        "fk_saldos_cruzados_usuario_a",
    );
    await expectDomainError(
        repos.userRepository.delete(second),
        ForeignKeyViolationError,
        "fk_saldos_cruzados_usuario_b",
    );
    await expectDomainError(
        rawDelete(groupSchema as never, { id: DEMO_GROUP_ID }),
        ForeignKeyViolationError,
        "fk_miembros_grupo_grupo",
    );

    const insert = (a: string, b: string) =>
        dataSource
            .query(
                `INSERT INTO saldos_cruzados (grupo_id, usuario_a_id, usuario_b_id, monto_centavos, actualizado_en) VALUES ($1, $2, $3, 0, now())`,
                [DEMO_GROUP_ID, a, b],
            )
            .catch((error: unknown) => {
                throw translatePersistenceError(error);
            });
    await expectDomainError(insert(high, low), DataIntegrityError, "ck_saldos_cruzados_orden");
    await expectDomainError(insert(low, low), DataIntegrityError, "ck_saldos_cruzados_orden");
});

void test("un usuario, categoría u hogar eliminados lógicamente siguen referenciados y no se pueden borrar", async () => {
    const lone = User.create({ id: randomUUID(), email: "lone@example.test", passwordHash: "x", name: "L" });
    await repos.userRepository.save(lone);
    const expense = newExpense();
    await repos.expenseRepository.save(expense);
    const participation = newParticipation(expense.id, lone.id);
    await repos.expenseParticipationRepository.save(participation);
    const now = new Date();
    await repos.expenseParticipationRepository.softDeleteByExpense(expense.id, now);
    await repos.expenseRepository.softDelete(expense.id, now);
    assert.equal(await repos.expenseRepository.findById(expense.id), null);

    await expectDomainError(
        repos.userRepository.delete(lone.id),
        ForeignKeyViolationError,
        "fk_participaciones_gasto_usuario",
    );
    await expectDomainError(
        repos.expenseCategoryRepository.delete(FIXTURE_CATEGORY_ID),
        ForeignKeyViolationError,
        "fk_gastos_categoria",
    );
    await repos.groupRepository.softDelete(DEMO_GROUP_ID, now);
    await expectDomainError(
        rawDelete(groupSchema as never, { id: DEMO_GROUP_ID }),
        ForeignKeyViolationError,
        "fk_miembros_grupo_grupo",
    );
    assert.ok(await repos.groupRepository.findById(DEMO_GROUP_ID, { includeDeleted: true }));
});

void test("cada CHECK de las tablas de grupos rechaza un valor imposible con DataIntegrityError", async () => {
    const group = toGroupRow(newGroup());
    const membership = toMembershipRow(
        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: randomUUID(), role: GroupRole.MEMBER }),
    );
    const category = toExpenseCategoryRow(ExpenseCategory.create({ id: randomUUID(), name: "Nueva" }));
    const expenseRow = toExpenseRow(newExpense());
    const savedExpense = newExpense();
    await repos.expenseRepository.save(savedExpense);
    const participation = toParticipationRow(newParticipation(savedExpense.id));
    const settlement = toSettlementRow(newSettlement());
    const budget = toBudgetRow(newBudget());

    const cases: RawCase[] = [
        ["ck_grupos_hogar_nombre", groupSchema as never, () => ({ ...group, nombre: "   " })],
        ["ck_grupos_hogar_descripcion", groupSchema as never, () => ({ ...group, descripcion: "  " })],
        ["ck_grupos_hogar_eliminacion", groupSchema as never, () => ({ ...group, eliminado_en: LONG_AGO })],
        ["ck_miembros_grupo_rol", groupMembershipSchema as never, () => ({ ...membership, rol: "BOSS" })],
        ["ck_categorias_gasto_nombre", expenseCategorySchema as never, () => ({ ...category, nombre: " " })],
        ["ck_gastos_monto", expenseSchema as never, () => ({ ...expenseRow, monto_centavos: 0 })],
        ["ck_gastos_monto", expenseSchema as never, () => ({ ...expenseRow, monto_centavos: -5 })],
        ["ck_gastos_descripcion", expenseSchema as never, () => ({ ...expenseRow, descripcion: "  " })],
        ["ck_gastos_notas", expenseSchema as never, () => ({ ...expenseRow, notas: "  " })],
        ["ck_gastos_eliminacion", expenseSchema as never, () => ({ ...expenseRow, eliminado_en: LONG_AGO })],
        [
            "ck_participaciones_gasto_monto",
            expenseParticipationSchema as never,
            () => ({ ...participation, monto_centavos: -1 }),
        ],
        [
            "ck_participaciones_gasto_eliminacion",
            expenseParticipationSchema as never,
            () => ({ ...participation, eliminado_en: LONG_AGO }),
        ],
        ["ck_liquidaciones_estado", settlementSchema as never, () => ({ ...settlement, estado: "WEIRD" })],
        ["ck_liquidaciones_monto", settlementSchema as never, () => ({ ...settlement, monto_centavos: 0 })],
        [
            "ck_liquidaciones_partes",
            settlementSchema as never,
            () => ({ ...settlement, para_usuario_id: settlement.de_usuario_id }),
        ],
        [
            "ck_liquidaciones_verificacion",
            settlementSchema as never,
            () => ({ ...settlement, pagado_en: null, verificado_en: new Date() }),
        ],
        ["ck_liquidaciones_notas", settlementSchema as never, () => ({ ...settlement, notas: " " })],
        ["ck_liquidaciones_eliminacion", settlementSchema as never, () => ({ ...settlement, eliminado_en: LONG_AGO })],
        ["ck_presupuestos_monto", budgetSchema as never, () => ({ ...budget, monto_limite_centavos: 0 })],
        ["ck_presupuestos_periodo", budgetSchema as never, () => ({ ...budget, periodo_fin: budget.periodo_inicio })],
        [
            "ck_presupuestos_periodo",
            budgetSchema as never,
            () => ({ ...budget, periodo_fin: new Date(budget.periodo_inicio.getTime() - 1) }),
        ],
    ];

    for (const [constraint, table, mutate] of cases) {
        await expectDomainError(insertRaw(table, mutate()), DataIntegrityError, constraint);
    }
});

void test("un nombre de categoría que solo cambia mayúsculas viola uq_categorias_gasto_nombre", async () => {
    const error = await expectDomainError(
        repos.expenseCategoryRepository.save(ExpenseCategory.create({ id: randomUUID(), name: "CATEGORIA de PRUEBA" })),
        UniqueConstraintViolationError,
        "uq_categorias_gasto_nombre",
    );
    assert.deepEqual(error.cause, {
        sqlState: "23505",
        constraint: "uq_categorias_gasto_nombre",
        table: "categorias_gasto",
    });
});

void test("un participante activo repetido viola la unicidad parcial y deja de hacerlo tras el borrado lógico", async () => {
    const expense = newExpense();
    await repos.expenseRepository.save(expense);
    const first = newParticipation(expense.id);
    await repos.expenseParticipationRepository.save(first);
    await expectDomainError(
        repos.expenseParticipationRepository.save(newParticipation(expense.id)),
        UniqueConstraintViolationError,
        "uq_participaciones_gasto_gasto_usuario",
    );
    await repos.expenseParticipationRepository.softDelete(first.id, new Date());
    await repos.expenseParticipationRepository.save(newParticipation(expense.id));
    assert.equal((await repos.expenseParticipationRepository.findByExpense(expense.id)).length, 1);
});

void test("el borrado lógico con una fecha anterior a la creación lanza DataIntegrityError en Postgres", async () => {
    const expense = newExpense();
    await repos.expenseRepository.save(expense);
    const participation = newParticipation(expense.id);
    await repos.expenseParticipationRepository.save(participation);
    const settlement = newSettlement();
    await repos.settlementRepository.save(settlement);
    const group = newGroup();
    await repos.groupRepository.save(group);

    await expectDomainError(
        repos.groupRepository.softDelete(group.id, LONG_AGO),
        DataIntegrityError,
        "ck_grupos_hogar_eliminacion",
    );
    await expectDomainError(
        repos.expenseRepository.softDelete(expense.id, LONG_AGO),
        DataIntegrityError,
        "ck_gastos_eliminacion",
    );
    await expectDomainError(
        repos.expenseParticipationRepository.softDelete(participation.id, LONG_AGO),
        DataIntegrityError,
        "ck_participaciones_gasto_eliminacion",
    );
    await expectDomainError(
        repos.expenseParticipationRepository.softDeleteByExpense(expense.id, LONG_AGO),
        DataIntegrityError,
        "ck_participaciones_gasto_eliminacion",
    );
    await expectDomainError(
        repos.settlementRepository.softDelete(settlement.id, LONG_AGO),
        DataIntegrityError,
        "ck_liquidaciones_eliminacion",
    );
    assert.ok(await repos.groupRepository.findById(group.id));
    assert.ok(await repos.expenseRepository.findById(expense.id));
});

void test("las tablas de grupos no se escriben con un identificador que no sea UUID", async () => {
    await expectDomainError(
        insertRaw(groupSchema as never, { ...toGroupRow(newGroup()), id: "not-a-uuid" }),
        DataIntegrityError,
    );
});
