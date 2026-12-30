import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { ExpenseParticipation } from "../src/domain/entities/expense-participation.js";
import { Expense } from "../src/domain/entities/expense.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { GroupRole, SettlementStatus } from "../src/domain/enums.js";
import { DomainValidationError, InvalidExpenseError } from "../src/domain/errors.js";
import { BASE_EXPENSE_CATEGORIES } from "../src/domain/expense-category-catalog.js";
import { Money } from "../src/domain/value-objects/money.js";
import { testFolio } from "./support/folio.js";

const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
const ID = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

function newExpense(overrides: Partial<Parameters<typeof Expense.create>[0]> = {}): Expense {
    return Expense.create({
        id: ID,
        groupId: ID,
        folio: testFolio(),
        paidBy: ID,
        categoryId: ID,
        description: "  Super  ",
        amountInCents: 1_000,
        ...overrides,
    });
}

function newSettlement(overrides: Partial<Parameters<typeof SettlementPayment.create>[0]> = {}): SettlementPayment {
    return SettlementPayment.create({
        id: ID,
        groupId: ID,
        fromUserId: ID,
        toUserId: ID_B,
        amountInCents: 500,
        ...overrides,
    });
}

void test("el grupo recorta nombre y descripción, deja la descripción vacía en null y rechaza nombres vacíos", () => {
    const group = Group.create({ id: ID, name: "  Casa  ", description: "   ", createdBy: ID });
    assert.equal(group.name, "Casa");
    assert.equal(group.description, null);
    assert.equal(group.updatedAt.getTime(), group.createdAt.getTime());
    assert.equal(group.deletedAt, null);
    assert.equal(group.isDeleted(), false);
    assert.throws(() => Group.create({ id: ID, name: "  ", createdBy: ID }), DomainValidationError);
});

void test("actualizar un grupo avanza updatedAt, conserva createdAt y rechaza un nombre vacío sin cambiar nada", () => {
    const group = Group.restore({
        id: ID,
        name: "Casa",
        description: "Vieja",
        createdBy: ID,
        createdAt: LONG_AGO,
        updatedAt: LONG_AGO,
        deletedAt: null,
    });
    group.update({ description: "  Nueva  " });
    assert.equal(group.description, "Nueva");
    assert.equal(group.name, "Casa");
    assert.ok(group.updatedAt.getTime() > LONG_AGO.getTime());
    assert.equal(group.createdAt.getTime(), LONG_AGO.getTime());
    group.update({ description: "" });
    assert.equal(group.description, null);
    group.rename(" Depa ");
    assert.equal(group.name, "Depa");
    assert.throws(() => {
        group.update({ name: "   " });
    }, DomainValidationError);
    assert.equal(group.name, "Depa");
});

void test("un grupo eliminado fija updatedAt a la hora de borrado y rechaza borrar de nuevo, fechas anteriores y cambios", () => {
    const group = Group.restore({
        id: ID,
        name: "Casa",
        description: null,
        createdBy: ID,
        createdAt: LONG_AGO,
        updatedAt: LONG_AGO,
        deletedAt: null,
    });
    assert.throws(() => {
        group.markDeleted(new Date("2019-01-01T00:00:00.000Z"));
    }, DomainValidationError);
    assert.equal(group.isDeleted(), false);
    const at = new Date("2026-02-03T04:05:06.789Z");
    group.markDeleted(at);
    assert.equal(group.isDeleted(), true);
    assert.equal(group.deletedAt?.getTime(), at.getTime());
    assert.equal(group.updatedAt.getTime(), at.getTime());
    assert.throws(() => {
        group.markDeleted(at);
    }, DomainValidationError);
    assert.throws(() => {
        group.rename("Otro");
    }, DomainValidationError);
    assert.throws(() => {
        group.update({ description: "x" });
    }, DomainValidationError);
});

void test("restaurar un grupo conserva todos los campos", () => {
    const updatedAt = new Date("2026-01-02T03:04:05.678Z");
    const deletedAt = new Date("2026-03-04T05:06:07.890Z");
    const group = Group.restore({
        id: ID,
        name: "Casa",
        description: "d",
        createdBy: ID_B,
        createdAt: LONG_AGO,
        updatedAt,
        deletedAt,
    });
    assert.deepEqual(
        [group.id, group.name, group.description, group.createdBy, group.isDeleted()],
        [ID, "Casa", "d", ID_B, true],
    );
    assert.equal(group.createdAt.getTime(), LONG_AGO.getTime());
    assert.equal(group.updatedAt.getTime(), updatedAt.getTime());
    assert.equal(group.deletedAt?.getTime(), deletedAt.getTime());
});

void test("la pertenencia restaurada conserva rol y fecha de ingreso", () => {
    const membership = GroupMembership.restore({
        groupId: ID,
        userId: ID_B,
        role: GroupRole.READER,
        joinedAt: LONG_AGO,
    });
    assert.equal(membership.role, GroupRole.READER);
    assert.equal(membership.joinedAt.getTime(), LONG_AGO.getTime());
    assert.equal(
        new GroupMembership({ groupId: ID, userId: ID, role: GroupRole.MEMBER }).joinedAt instanceof Date,
        true,
    );
});

void test("la categoría recorta el nombre, rechaza vacíos y renombrar avanza updatedAt", () => {
    const category = ExpenseCategory.restore({ id: ID, name: "Renta", createdAt: LONG_AGO, updatedAt: LONG_AGO });
    category.rename("  Alquiler ");
    assert.equal(category.name, "Alquiler");
    assert.ok(category.updatedAt.getTime() > LONG_AGO.getTime());
    assert.equal(category.createdAt.getTime(), LONG_AGO.getTime());
    assert.throws(() => {
        category.rename(" ");
    }, DomainValidationError);
    assert.equal(category.name, "Alquiler");
    assert.throws(() => ExpenseCategory.create({ id: ID, name: "" }), DomainValidationError);
    const created = ExpenseCategory.create({ id: ID, name: " Café " });
    assert.equal(created.name, "Café");
    assert.equal(created.updatedAt.getTime(), created.createdAt.getTime());
});

void test("el catálogo base tiene siete categorías con ids y nombres únicos", () => {
    assert.deepEqual(
        BASE_EXPENSE_CATEGORIES.map((category) => category.name),
        ["Alimentos", "Renta", "Servicios", "Transporte", "Entretenimiento", "Salud", "Otros"],
    );
    assert.equal(new Set(BASE_EXPENSE_CATEGORIES.map((category) => category.id)).size, 7);
    assert.equal(new Set(BASE_EXPENSE_CATEGORIES.map((category) => category.name.toLowerCase())).size, 7);
});

void test("el gasto recorta textos, convierte notas vacías en null y valida monto, descripción y fecha", () => {
    const expense = newExpense({ notes: "   " });
    assert.equal(expense.description, "Super");
    assert.equal(expense.notes, null);
    assert.equal(expense.amount.amountInCents, 1_000);
    assert.equal(expense.updatedAt.getTime(), expense.createdAt.getTime());
    assert.equal(expense.deletedAt, null);
    assert.equal(newExpense({ notes: " nota " }).notes, "nota");
    for (const amountInCents of [0, -1, 1.5, Number.NaN]) {
        assert.throws(() => newExpense({ amountInCents }), InvalidExpenseError, String(amountInCents));
    }
    assert.throws(() => newExpense({ description: "  " }), DomainValidationError);
    assert.throws(() => newExpense({ date: new Date("nope") }), DomainValidationError);
});

void test("modificar un gasto devuelve otra instancia con updatedAt nuevo y createdAt intacto", () => {
    const original = Expense.restore({
        ...newExpense().toProps(),
        createdAt: LONG_AGO,
        updatedAt: LONG_AGO,
    });
    const date = new Date("2026-05-06T07:08:09.123Z");
    const changed = original.with({ amountInCents: 2_500, notes: " n ", description: " Otra ", date });
    assert.notEqual(changed, original);
    assert.equal(original.amount.amountInCents, 1_000);
    assert.equal(changed.amount.amountInCents, 2_500);
    assert.equal(changed.notes, "n");
    assert.equal(changed.description, "Otra");
    assert.equal(changed.date.getTime(), date.getTime());
    assert.ok(changed.updatedAt.getTime() > LONG_AGO.getTime());
    assert.equal(changed.createdAt.getTime(), LONG_AGO.getTime());
    assert.equal(changed.with({ notes: null }).notes, null);
    assert.equal(changed.with({ categoryId: ID_B }).categoryId, ID_B);
    assert.throws(() => {
        original.with({ amountInCents: 0 });
    }, InvalidExpenseError);
    assert.throws(() => {
        original.with({ description: " " });
    }, DomainValidationError);
});

void test("un gasto eliminado conserva sus datos, fija updatedAt y rechaza borrar de nuevo, fechas anteriores y cambios", () => {
    const expense = Expense.restore({ ...newExpense().toProps(), createdAt: LONG_AGO, updatedAt: LONG_AGO });
    assert.throws(() => {
        expense.softDeleted(new Date("2019-01-01T00:00:00.000Z"));
    }, DomainValidationError);
    const at = new Date("2026-02-03T04:05:06.789Z");
    const deleted = expense.softDeleted(at);
    assert.equal(deleted.isDeleted(), true);
    assert.equal(expense.isDeleted(), false);
    assert.equal(deleted.deletedAt?.getTime(), at.getTime());
    assert.equal(deleted.updatedAt.getTime(), at.getTime());
    assert.equal(deleted.amount.amountInCents, 1_000);
    assert.throws(() => {
        deleted.softDeleted(at);
    }, DomainValidationError);
    assert.throws(() => {
        deleted.with({ notes: "x" });
    }, DomainValidationError);
});

void test("restaurar un gasto conserva todos los campos", () => {
    const props = {
        id: ID,
        groupId: ID_B,
        folio: 9,
        paidBy: ID,
        categoryId: ID_B,
        customCategory: true,
        shoppingListId: ID,
        description: "d",
        notes: "n",
        amount: Money.fromCents(77),
        date: new Date("2026-05-06T07:08:09.123Z"),
        createdAt: LONG_AGO,
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        deletedAt: new Date("2026-02-01T00:00:00.000Z"),
    };
    assert.deepEqual(Expense.restore(props).toProps(), props);
});

void test("la participación acepta monto cero y rechaza negativos y no enteros", () => {
    const zero = ExpenseParticipation.create({ id: ID, expenseId: ID, userId: ID, amountInCents: 0 });
    assert.equal(zero.amount.amountInCents, 0);
    assert.equal(zero.deletedAt, null);
    for (const amountInCents of [-1, 0.5, Number.NaN]) {
        assert.throws(
            () => ExpenseParticipation.create({ id: ID, expenseId: ID, userId: ID, amountInCents }),
            InvalidExpenseError,
            String(amountInCents),
        );
    }
});

void test("una participación eliminada fija deletedAt y rechaza borrarse otra vez o con fecha anterior", () => {
    const participation = ExpenseParticipation.restore({
        id: ID,
        expenseId: ID,
        userId: ID_B,
        amount: Money.fromCents(300),
        createdAt: LONG_AGO,
        deletedAt: null,
    });
    assert.throws(() => {
        participation.softDeleted(new Date("2019-01-01T00:00:00.000Z"));
    }, DomainValidationError);
    const at = new Date("2026-02-03T04:05:06.789Z");
    const deleted = participation.softDeleted(at);
    assert.equal(deleted.isDeleted(), true);
    assert.equal(participation.isDeleted(), false);
    assert.equal(deleted.deletedAt?.getTime(), at.getTime());
    assert.equal(deleted.amount.amountInCents, 300);
    assert.throws(() => {
        deleted.softDeleted(at);
    }, DomainValidationError);
});

void test("SettlementStatus tiene los cinco estados del plan", () => {
    assert.deepEqual(Object.values(SettlementStatus), [
        "CALCULATED_PENDING",
        "NOTIFIED",
        "PAID_UNDER_REVIEW",
        "VERIFIED_SETTLED",
        "CANCELLED",
    ]);
});

void test("la liquidación nace pendiente, sin fechas de pago y valida monto y partes", () => {
    const settlement = newSettlement({ notes: "  " });
    assert.equal(settlement.status, SettlementStatus.CALCULATED_PENDING);
    assert.equal(settlement.notes, null);
    assert.equal(settlement.paidAt, null);
    assert.equal(settlement.verifiedAt, null);
    assert.equal(settlement.updatedAt.getTime(), settlement.createdAt.getTime());
    for (const amountInCents of [0, -5, 2.5]) {
        assert.throws(() => newSettlement({ amountInCents }), InvalidExpenseError, String(amountInCents));
    }
    assert.throws(() => newSettlement({ toUserId: ID }), InvalidExpenseError);
});

void test("modificar una liquidación cambia estado, notas y fechas, avanza updatedAt y exige pagado_en antes de verificar", () => {
    const original = SettlementPayment.restore({
        ...newSettlement().toProps(),
        createdAt: LONG_AGO,
        updatedAt: LONG_AGO,
    });
    const paidAt = new Date("2026-05-06T07:08:09.123Z");
    const paid = original.with({
        paidAt,
        status: SettlementStatus.PAID_UNDER_REVIEW,
        notes: " ok ",
        amountInCents: 900,
    });
    assert.equal(paid.status, SettlementStatus.PAID_UNDER_REVIEW);
    assert.equal(paid.notes, "ok");
    assert.equal(paid.amount.amountInCents, 900);
    assert.equal(paid.paidAt?.getTime(), paidAt.getTime());
    assert.ok(paid.updatedAt.getTime() > LONG_AGO.getTime());
    assert.equal(paid.createdAt.getTime(), LONG_AGO.getTime());
    assert.equal(original.status, SettlementStatus.CALCULATED_PENDING);

    const verified = paid.with({ verifiedAt: paidAt, status: SettlementStatus.VERIFIED_SETTLED });
    assert.equal(verified.verifiedAt?.getTime(), paidAt.getTime());
    assert.equal(verified.with({ verifiedAt: null }).verifiedAt, null);
    assert.throws(() => {
        original.with({ verifiedAt: paidAt });
    }, InvalidExpenseError);
    assert.throws(() => verified.with({ paidAt: null }), InvalidExpenseError);
    assert.throws(() => {
        original.with({ amountInCents: 0 });
    }, InvalidExpenseError);
    assert.throws(() => {
        original.with({ status: "BOGUS" as unknown as SettlementStatus });
    }, DomainValidationError);
    assert.throws(() => {
        original.with({ paidAt: new Date("nope") });
    }, DomainValidationError);
});

void test("una liquidación eliminada rechaza cambios y un segundo borrado, y restaurar conserva todos los campos", () => {
    const base = SettlementPayment.restore({ ...newSettlement().toProps(), createdAt: LONG_AGO, updatedAt: LONG_AGO });
    const at = new Date("2026-02-03T04:05:06.789Z");
    assert.throws(() => {
        base.softDeleted(new Date("2019-01-01T00:00:00.000Z"));
    }, DomainValidationError);
    const deleted = base.softDeleted(at);
    assert.equal(deleted.isDeleted(), true);
    assert.equal(deleted.updatedAt.getTime(), at.getTime());
    assert.throws(() => {
        deleted.with({ notes: "x" });
    }, DomainValidationError);
    assert.throws(() => {
        deleted.softDeleted(at);
    }, DomainValidationError);

    const props = {
        id: ID,
        groupId: ID_B,
        fromUserId: ID,
        toUserId: ID_B,
        amount: Money.fromCents(42),
        status: SettlementStatus.NOTIFIED,
        notes: "n",
        paidAt: new Date("2026-01-01T00:00:00.000Z"),
        verifiedAt: new Date("2026-01-02T00:00:00.000Z"),
        createdAt: LONG_AGO,
        updatedAt: new Date("2026-01-03T00:00:00.000Z"),
        deletedAt: null,
    };
    assert.deepEqual(SettlementPayment.restore(props).toProps(), props);
});
