import { test } from "node:test";
import { chargeNextOn } from "./support/charge-next-installment.js";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { Account } from "../src/domain/entities/account.js";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { ExpenseParticipation } from "../src/domain/entities/expense-participation.js";
import { Expense } from "../src/domain/entities/expense.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { Movement } from "../src/domain/entities/movement.js";
import { RecurringPayment } from "../src/domain/entities/recurring-payment.js";
import { User } from "../src/domain/entities/user.js";
import {
    AccountType,
    GroupRole,
    MovementCategory,
    MovementType,
    PurchaseCycle,
    RecurringFrequency,
    SettlementStatus,
    UserRole,
} from "../src/domain/enums.js";
import { PersistenceError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";
import {
    toAccount,
    toAccountRow,
    toAuditLogRow,
    toStoredAuditRecord,
    toExpense,
    toExpenseCategory,
    toExpenseCategoryRow,
    toExpenseRow,
    toGroup,
    toGroupRow,
    toMembership,
    toMembershipRow,
    toParticipation,
    toParticipationRow,
    toSettlement,
    toSettlementRow,
    toMovement,
    toMovementRow,
    toPurchase,
    toPurchaseRow,
    toRecurringPayment,
    toRecurringPaymentRow,
    toUser,
    toUserRow,
} from "../src/infrastructure/postgres/row-mappers.js";

import { makeAuditEntry } from "./support/audit-log.js";
import { testFolio } from "./support/folio.js";

const SENTINEL = "ROWVALUESENTINEL";

void test("usuario ida y vuelta con correo en minúsculas y fecha al milisegundo", () => {
    const user = User.create({ id: "u", email: " Mixed@Example.TEST ", passwordHash: "hash", name: "Nombre" });
    const row = toUserRow(user);
    assert.equal(row.email, "mixed@example.test");
    const back = toUser(row);
    assert.equal(back.email.toString(), "mixed@example.test");
    assert.equal(back.passwordHash, "hash");
    assert.equal(back.createdAt.getTime(), user.createdAt.getTime());
});

void test("el rol de administrador hace ida y vuelta por la fila y Miembro es el valor por defecto", () => {
    const admin = User.create({
        id: "u",
        email: "a@b.co",
        passwordHash: "h",
        name: "n",
        role: UserRole.HOUSEHOLD_ADMIN,
    });
    assert.equal(toUserRow(admin).role, "HOUSEHOLD_ADMIN");
    assert.equal(toUser(toUserRow(admin)).role, UserRole.HOUSEHOLD_ADMIN);
    assert.equal(toUserRow(User.create({ id: "u", email: "a@b.co", passwordHash: "h", name: "n" })).role, "MEMBER");
});

void test("cuenta de débito y de crédito (límite y corte) ida y vuelta", () => {
    const debit = Account.create({ id: "a", userId: "u", name: "Débito", type: AccountType.DEBIT });
    debit.applyMovement(MovementType.INCOME, Money.fromCents(1_500));
    const debitBack = toAccount(toAccountRow(debit));
    assert.equal(debitBack.currentBalance.amountInCents, 1_500);
    assert.equal(debitBack.creditLimit, null);

    const credit = Account.create({
        id: "c",
        userId: "u",
        name: "Crédito",
        type: AccountType.CREDIT,
        creditLimitInCents: 50_000,
        cutOffDay: 20,
    });
    credit.applyMovement(MovementType.EXPENSE, Money.fromCents(10_000));
    const row = toAccountRow(credit);
    assert.equal(row.credit_limit_cents, 50_000);
    assert.equal(row.cut_off_day, 20);
    assert.equal(row.balance_cents, 10_000);
    const back = toAccount(row);
    assert.equal(back.availableCredit?.amountInCents, 40_000);
    assert.equal(back.cutOffDay, 20);
    assert.equal(row.payment_due_days, null);
    assert.equal(back.paymentDueDays, null);

    const withDays = Account.create({
        id: "d",
        userId: "u",
        name: "Crédito",
        type: AccountType.CREDIT,
        creditLimitInCents: 50_000,
        cutOffDay: 20,
        paymentDueDays: 25,
    });
    const rowWithDays = toAccountRow(withDays);
    assert.equal(rowWithDays.payment_due_days, 25);
    assert.equal(toAccount(rowWithDays).paymentDueDays, 25);
});

void test("movimiento ingreso, transferencia y MSI ida y vuelta", () => {
    const date = new Date("2026-02-03T04:05:06.789Z");
    const income = Movement.create({
        id: "m1",
        accountId: "a",
        type: MovementType.INCOME,
        amountInCents: 100,
        category: MovementCategory.OTHER,
        description: "d",
        date,
    });
    const incomeBack = toMovement(toMovementRow(income));
    assert.equal(incomeBack.category, MovementCategory.OTHER);
    assert.equal(incomeBack.date.getTime(), date.getTime());

    const transfer = Movement.create({
        id: "m2",
        accountId: "a",
        destinationAccountId: "b",
        type: MovementType.TRANSFER,
        amountInCents: 200,
        description: "t",
    });
    const transferBack = toMovement(toMovementRow(transfer));
    assert.equal(transferBack.destinationAccountId, "b");
    assert.equal(transferBack.category, null);

    const msi = Movement.create({
        id: "m3",
        accountId: "a",
        type: MovementType.EXPENSE,
        amountInCents: 300,
        description: "msi",
        installmentPurchaseId: "p",
    });
    assert.equal(toMovement(toMovementRow(msi)).installmentPurchaseId, "p");
});

void test("compra a MSI ida y vuelta conserva contadores y estado", () => {
    const purchase = InstallmentPurchase.create({
        id: "p",
        accountId: "a",
        description: "TV",
        totalAmountInCents: 120_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10_000,
    });
    chargeNextOn(purchase);
    purchase.advanceInstallments(3);
    purchase.cancel();
    const back = toPurchase(toPurchaseRow(purchase));
    assert.equal(back.paidInstallments, 1);
    assert.equal(back.advancedInstallments, 3);
    assert.equal(back.isActive, false);
    assert.equal(back.startDate.getTime(), purchase.startDate.getTime());
});

void test("R12: el abono parcial ida y vuelta por la fila de la compra", () => {
    const purchase = InstallmentPurchase.create({
        id: "p",
        accountId: "a",
        description: "TV",
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
    purchase.prepayAmount(Money.fromCents(2_600));
    const row = toPurchaseRow(purchase);
    assert.equal(row.partial_paid_cents, 200);
    assert.equal(toPurchase(row).partialPaidInCents, 200);
    assert.equal(toPurchase(row).remainingDebt.amountInCents, 400);
    assert.throws(() => toPurchase({ ...row, partial_paid_cents: 300 }), PersistenceError);
});

void test("R17: reserva, ciclo, calendario y numero de mensualidad ida y vuelta", () => {
    const card = Account.create({
        id: "c",
        userId: "u",
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 500_000,
        cutOffDay: 13,
        cutOffDayPurchaseCycle: PurchaseCycle.CLOSING,
    });
    card.reserveCredit(Money.fromCents(120_000));
    const row = toAccountRow(card);
    assert.equal(row.installment_reserved_cents, 120_000);
    assert.equal(row.cut_off_day_purchase_cycle, "CLOSING");
    const back = toAccount(row);
    assert.equal(back.installmentReserved.amountInCents, 120_000);
    assert.equal(back.cutOffDayPurchaseCycle, PurchaseCycle.CLOSING);
    assert.equal(toAccountRow(validDebit()).cut_off_day_purchase_cycle, null);
    assert.equal(toAccount(toAccountRow(validDebit())).cutOffDayPurchaseCycle, null);

    const purchase = InstallmentPurchase.create({
        id: "p",
        accountId: "c",
        description: "TV",
        totalAmountInCents: 120_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10_000,
        schedule: { chargeDay: 13, today: { year: 2026, month: 12, day: 11 }, cycle: null },
    });
    const purchaseRow = toPurchaseRow(purchase);
    assert.equal(purchaseRow.charge_day, 13);
    assert.equal(purchaseRow.next_charge_date, "2026-12-13");
    assert.deepEqual(toPurchase(purchaseRow).nextChargeDate, { year: 2026, month: 12, day: 13 });
    assert.equal(
        toPurchaseRow(
            InstallmentPurchase.create({
                id: "q",
                accountId: "c",
                description: "x",
                totalAmountInCents: 100,
                totalInstallments: 1,
                monthlyPaymentInCents: 100,
            }),
        ).next_charge_date,
        null,
    );

    const charge = Movement.create({
        id: "m",
        accountId: "c",
        type: MovementType.EXPENSE,
        amountInCents: 10_000,
        description: "cargo",
        installmentPurchaseId: "p",
        installmentNumber: 3,
    });
    assert.equal(toMovementRow(charge).installment_number, 3);
    assert.equal(toMovement(toMovementRow(charge)).installmentNumber, 3);
});

void test("R17: filas con ciclo, fecha o calendario corruptos lanzan PersistenceError", () => {
    assertCorrupt(() => toAccount({ ...toAccountRow(validDebit()), cut_off_day_purchase_cycle: "LATER" }));
    const purchaseRow = toPurchaseRow(
        InstallmentPurchase.create({
            id: "p",
            accountId: "c",
            description: "x",
            totalAmountInCents: 100,
            totalInstallments: 1,
            monthlyPaymentInCents: 100,
        }),
    );
    assertCorrupt(() => toPurchase({ ...purchaseRow, next_charge_date: "2026-02-30" }));
});

function validDebit(): Account {
    return Account.create({ id: "a", userId: "u", name: "Débito", type: AccountType.DEBIT });
}

function validAccountRow() {
    return toAccountRow(Account.create({ id: "a", userId: "u", name: SENTINEL, type: AccountType.DEBIT }));
}

function assertCorrupt(build: () => unknown): void {
    assert.throws(build, (error: unknown) => {
        assert.ok(error instanceof PersistenceError);
        assert.equal(error.message, "stored row cannot be rehydrated");
        assert.ok(!inspect(error, { depth: 10 }).includes(SENTINEL));
        return true;
    });
}

void test("filas corruptas lanzan PersistenceError y no filtran valores", () => {
    assertCorrupt(() => toAccount({ ...validAccountRow(), type: "WEIRD" }));
    assertCorrupt(() => toAccount({ ...validAccountRow(), balance_cents: -5 }));
    assertCorrupt(() => toAccount({ ...validAccountRow(), balance_cents: 1.5 }));
    assertCorrupt(() => toAccount({ ...validAccountRow(), created_at: new Date("nope") }));
    assertCorrupt(() => toAccount({ ...validAccountRow(), payment_due_days: 29 }));
    assertCorrupt(() => toAccount({ ...validAccountRow(), payment_due_days: 1.5 }));

    const user = toUserRow(User.create({ id: "u", email: "a@b.co", passwordHash: SENTINEL, name: "n" }));
    assertCorrupt(() => toUser({ ...user, email: `not-an-email-${SENTINEL}` }));
    assertCorrupt(() => toUser({ ...user, role: `ROOT-${SENTINEL}` }));

    const movement = toMovementRow(
        Movement.create({
            id: "m",
            accountId: "a",
            type: MovementType.EXPENSE,
            amountInCents: 1,
            description: SENTINEL,
        }),
    );
    assertCorrupt(() => toMovement({ ...movement, category: "UNKNOWN" }));
    assertCorrupt(() => toMovement({ ...movement, type: "WEIRD" }));
    assertCorrupt(() => toMovement({ ...movement, posted_date: "2026-02-30" }));
    assertCorrupt(() =>
        toRecurringPayment({ ...toRecurringPaymentRow(RECURRING_SAMPLE), frequency: `WEEKLYISH-${SENTINEL}` }),
    );
});

const RECURRING_SAMPLE = RecurringPayment.create({
    id: "p",
    userId: "u",
    name: "Internet",
    amountInCents: 59900,
    frequency: RecurringFrequency.YEARLY,
    payDay: 29,
    payMonth: 2,
    startDate: { year: 2026, month: 12, day: 1 },
    accountId: "a",
    category: MovementCategory.UTILITIES,
    processingDays: 3,
    now: new Date("2026-12-01T10:00:00.000Z"),
});

void test("R15: el movimiento guarda fechas civiles como YYYY-MM-DD y las recupera iguales", () => {
    const linked = Movement.create({
        id: "m",
        accountId: "a",
        type: MovementType.EXPENSE,
        amountInCents: 5,
        description: "x",
        postedDate: { year: 2026, month: 12, day: 16 },
        recurringPaymentId: "p",
        occurrenceDate: { year: 2026, month: 12, day: 12 },
    });
    const row = toMovementRow(linked);
    assert.equal(row.posted_date, "2026-12-16");
    assert.equal(row.recurring_payment_id, "p");
    assert.equal(row.occurrence_date, "2026-12-12");
    const back = toMovement(row);
    assert.deepEqual(back.postedDate, { year: 2026, month: 12, day: 16 });
    assert.deepEqual(back.occurrenceDate, { year: 2026, month: 12, day: 12 });
    const plain = toMovementRow(
        Movement.create({ id: "n", accountId: "a", type: MovementType.EXPENSE, amountInCents: 5, description: "x" }),
    );
    assert.equal(plain.posted_date, null);
    assert.equal(plain.occurrence_date, null);
});

void test("R15: el pago recurrente ida y vuelta conserva calendario, categoria y centavos", () => {
    const row = toRecurringPaymentRow(RECURRING_SAMPLE);
    assert.equal(row.start_date, "2026-12-01");
    assert.equal(row.amount_cents, 59900);
    assert.equal(row.pay_month, 2);
    const back = toRecurringPayment(row);
    assert.deepEqual(back.startDate, { year: 2026, month: 12, day: 1 });
    assert.equal(back.frequency, RecurringFrequency.YEARLY);
    assert.equal(back.category, MovementCategory.UTILITIES);
    assert.equal(back.processingDays, 3);
    assert.equal(back.amount.amountInCents, 59900);
});

void test("la causa de una fila corrupta solo identifica la tabla", () => {
    try {
        toAccount({ ...validAccountRow(), type: "WEIRD" });
        assert.fail("expected a throw");
    } catch (error) {
        assert.ok(error instanceof PersistenceError);
        assert.deepEqual(error.cause, { sqlState: null, constraint: null, table: "accounts" });
    }
});

const DELETED_AT = new Date("2099-07-08T09:10:11.222Z");

void test("grupo ida y vuelta con descripción nula, fechas al milisegundo y marca de eliminación", () => {
    const group = Group.create({ id: "g", name: "Casa", createdBy: "u" });
    const row = toGroupRow(group);
    assert.deepEqual([row.nombre, row.descripcion, row.creado_por, row.eliminado_en], ["Casa", null, "u", null]);
    const back = toGroup(row);
    assert.equal(back.description, null);
    assert.equal(back.updatedAt.getTime(), group.updatedAt.getTime());
    assert.equal(back.isDeleted(), false);

    group.update({ description: "Con descripción" });
    group.markDeleted(DELETED_AT);
    const deletedBack = toGroup(toGroupRow(group));
    assert.equal(deletedBack.description, "Con descripción");
    assert.equal(deletedBack.deletedAt?.getTime(), DELETED_AT.getTime());
});

void test("pertenencia ida y vuelta conserva rol y fecha de ingreso", () => {
    const membership = new GroupMembership({ groupId: "g", userId: "u", role: GroupRole.READER });
    const row = toMembershipRow(membership);
    assert.deepEqual([row.grupo_id, row.usuario_id, row.rol], ["g", "u", "READER"]);
    const back = toMembership(row);
    assert.equal(back.role, GroupRole.READER);
    assert.equal(back.joinedAt.getTime(), membership.joinedAt.getTime());
});

void test("categoría ida y vuelta conserva nombre y fechas", () => {
    const category = ExpenseCategory.create({ id: "c", name: "Café" });
    const back = toExpenseCategory(toExpenseCategoryRow(category));
    assert.equal(back.name, "Café");
    assert.equal(back.updatedAt.getTime(), category.updatedAt.getTime());
});

void test("gasto ida y vuelta con notas nulas, monto grande y eliminación", () => {
    const date = new Date("2026-02-03T04:05:06.789Z");
    const expense = Expense.create({
        id: "e",
        groupId: "g",
        folio: testFolio(),
        paidBy: "u",
        categoryId: "c",
        description: "Súper",
        amountInCents: 987_654_321,
        date,
    });
    const row = toExpenseRow(expense);
    assert.deepEqual([row.notas, row.monto_centavos, row.grupo_id, row.categoria_id], [null, 987_654_321, "g", "c"]);
    const back = toExpense(row);
    assert.equal(back.notes, null);
    assert.equal(back.amount.amountInCents, 987_654_321);
    assert.equal(back.date.getTime(), date.getTime());

    const deletedBack = toExpense(toExpenseRow(expense.with({ notes: "n" }).softDeleted(DELETED_AT)));
    assert.equal(deletedBack.notes, "n");
    assert.equal(deletedBack.deletedAt?.getTime(), DELETED_AT.getTime());
});

void test("participación ida y vuelta admite monto cero y eliminación", () => {
    const participation = ExpenseParticipation.create({ id: "p", expenseId: "e", userId: "u", amountInCents: 0 });
    const row = toParticipationRow(participation);
    assert.deepEqual([row.gasto_id, row.usuario_id, row.monto_centavos, row.eliminado_en], ["e", "u", 0, null]);
    assert.equal(toParticipation(row).amount.amountInCents, 0);
    assert.equal(toParticipation(toParticipationRow(participation.softDeleted(DELETED_AT))).isDeleted(), true);
});

void test("liquidación ida y vuelta conserva estado, fechas de pago y verificación", () => {
    const paidAt = new Date("2026-03-04T05:06:07.890Z");
    const settlement = SettlementPayment.create({
        id: "s",
        groupId: "g",
        fromUserId: "a",
        toUserId: "b",
        amountInCents: 900,
    }).with({ paidAt, verifiedAt: paidAt, status: SettlementStatus.VERIFIED_SETTLED, notes: "listo" });
    const row = toSettlementRow(settlement);
    assert.deepEqual(
        [row.de_usuario_id, row.para_usuario_id, row.estado, row.notas, row.eliminado_en],
        ["a", "b", "VERIFIED_SETTLED", "listo", null],
    );
    const back = toSettlement(row);
    assert.equal(back.paidAt?.getTime(), paidAt.getTime());
    assert.equal(back.verifiedAt?.getTime(), paidAt.getTime());
    assert.equal(back.status, SettlementStatus.VERIFIED_SETTLED);

    const pending = toSettlement(
        toSettlementRow(
            SettlementPayment.create({ id: "s2", groupId: "g", fromUserId: "a", toUserId: "b", amountInCents: 1 }),
        ),
    );
    assert.deepEqual([pending.paidAt, pending.verifiedAt, pending.notes], [null, null, null]);
});

void test("filas corruptas de las entidades de grupo lanzan PersistenceError sin filtrar valores", () => {
    const group = toGroupRow(Group.create({ id: "g", name: SENTINEL, createdBy: "u" }));
    assertCorrupt(() => toGroup({ ...group, creado_en: new Date("nope") }));
    assertCorrupt(() => toGroup({ ...group, eliminado_en: new Date("nope") }));

    const membership = toMembershipRow(new GroupMembership({ groupId: SENTINEL, userId: "u", role: GroupRole.MEMBER }));
    assertCorrupt(() => toMembership({ ...membership, rol: `ROOT-${SENTINEL}` }));

    const category = toExpenseCategoryRow(ExpenseCategory.create({ id: "c", name: SENTINEL }));
    assertCorrupt(() => toExpenseCategory({ ...category, actualizado_en: new Date("nope") }));

    const expense = toExpenseRow(
        Expense.create({
            id: "e",
            groupId: "g",
            folio: testFolio(),
            paidBy: "u",
            categoryId: "c",
            description: SENTINEL,
            amountInCents: 5,
        }),
    );
    assertCorrupt(() => toExpense({ ...expense, monto_centavos: 1.5 }));
    assertCorrupt(() => toExpense({ ...expense, fecha: new Date("nope") }));

    const participation = toParticipationRow(
        ExpenseParticipation.create({ id: "p", expenseId: SENTINEL, userId: "u", amountInCents: 5 }),
    );
    assertCorrupt(() => toParticipation({ ...participation, monto_centavos: 0.5 }));

    const settlement = toSettlementRow(
        SettlementPayment.create({
            id: "s",
            groupId: "g",
            fromUserId: "a",
            toUserId: "b",
            amountInCents: 5,
            notes: SENTINEL,
        }),
    );
    assertCorrupt(() => toSettlement({ ...settlement, estado: `UNKNOWN-${SENTINEL}` }));
    assertCorrupt(() => toSettlement({ ...settlement, de_usuario_id: "b" }));
    assertCorrupt(() => toSettlement({ ...settlement, verificado_en: DELETED_AT }));
    assertCorrupt(() => toSettlement({ ...settlement, pagado_en: new Date("nope") }));
});

void test("la causa de una fila corrupta de cada tabla nueva solo identifica la tabla", () => {
    const cases: [string, () => unknown][] = [
        [
            "grupos_hogar",
            () =>
                toGroup({
                    ...toGroupRow(Group.create({ id: "g", name: "n", createdBy: "u" })),
                    creado_en: new Date("x"),
                }),
        ],
        ["miembros_grupo", () => toMembership({ grupo_id: "g", usuario_id: "u", rol: "X", unido_en: DELETED_AT })],
        [
            "categorias_gasto",
            () => toExpenseCategory({ id: "c", nombre: "n", creado_en: new Date("x"), actualizado_en: DELETED_AT }),
        ],
    ];
    for (const [table, build] of cases) {
        try {
            build();
            assert.fail("expected a throw");
        } catch (error) {
            assert.ok(error instanceof PersistenceError);
            assert.deepEqual(error.cause, { sqlState: null, constraint: null, table });
        }
    }
});

void test("R9: la entrada de auditoria hace ida y vuelta por la fila con nulos y estados", () => {
    const entry = makeAuditEntry({
        before: { id: "x", lista: [1, null] },
        after: { id: "x", monto: 20 },
        ipAddress: "::1",
    });
    const row = { ...toAuditLogRow(entry), seq: "7" };
    assert.deepEqual(
        [row.evento_id, row.accion, row.entidad, row.ip, row.antes, row.despues],
        [entry.eventId, entry.action, entry.entity, "::1", entry.before, entry.after],
    );
    const stored = toStoredAuditRecord(row);
    assert.equal(stored.kind, "domain");
    assert.equal(stored.sequence, 7);
    assert.deepEqual(stored.entry.toProps(), entry.toProps());

    const bare = makeAuditEntry({ groupId: null, ipAddress: null, before: null, after: null });
    const restoredRecord = toStoredAuditRecord({ ...toAuditLogRow(bare), seq: "1" });
    assert.equal(restoredRecord.kind, "domain");
    const restored = restoredRecord.entry;
    assert.deepEqual([restored.groupId, restored.ipAddress, restored.before, restored.after], [null, null, null, null]);
});

void test("R9: filas de auditoria corruptas lanzan PersistenceError sin filtrar valores y la causa solo nombra la tabla", () => {
    const row = { ...toAuditLogRow(makeAuditEntry()), seq: "3" };
    assertCorrupt(() => toStoredAuditRecord({ ...row, accion: `account.exploded-${SENTINEL}` }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, entidad: `grupo-${SENTINEL}` }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, entidad: "settlement" }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, seq: `x-${SENTINEL}` }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, seq: undefined }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, evento_id: `no-uuid-${SENTINEL}` }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, ocurrido_en: new Date("nope") }));
    assertCorrupt(() => toStoredAuditRecord({ ...row, despues: { passwordHash: SENTINEL } }));
    try {
        toStoredAuditRecord({ ...row, accion: "nope" });
        assert.fail("expected a throw");
    } catch (error) {
        assert.ok(error instanceof PersistenceError);
        assert.deepEqual(error.cause, { sqlState: null, constraint: null, table: "audit_logs" });
    }
});
