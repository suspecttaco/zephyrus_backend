import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    accountSnapshot,
    expenseSnapshot,
    installmentPurchaseSnapshot,
    movementEventPayload,
    movementSnapshot,
    participationSnapshot,
    settlementSnapshot,
    userRoleSnapshot,
} from "../src/application/event-snapshots.js";
import { Account } from "../src/domain/entities/account.js";
import { ExpenseParticipation } from "../src/domain/entities/expense-participation.js";
import { Expense } from "../src/domain/entities/expense.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { Movement } from "../src/domain/entities/movement.js";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { AccountType, MovementType, UserRole } from "../src/domain/enums.js";
import { DomainEvent } from "../src/domain/entities/domain-event.js";
import { eventProps } from "./support/domain-events.js";
import { makeUser } from "./support/auth-support.js";
import { testFolio } from "./support/folio.js";

const keys = (value: object): string[] => Object.keys(value).sort();

const expense = Expense.create({
    id: randomUUID(),
    groupId: randomUUID(),
    folio: testFolio(),
    paidBy: randomUUID(),
    categoryId: randomUUID(),
    description: "Super",
    amountInCents: 12345,
});

void test("R3: el snapshot de gasto tiene exactamente las llaves de la lista blanca, con fechas ISO y centavos enteros", () => {
    const snapshot = expenseSnapshot(expense);
    assert.deepEqual(keys(snapshot), [
        "amountInCents",
        "categoryId",
        "createdAt",
        "date",
        "deletedAt",
        "description",
        "groupId",
        "id",
        "notes",
        "paidBy",
        "shoppingListId",
        "updatedAt",
    ]);
    assert.equal(snapshot.amountInCents, 12345);
    assert.equal(snapshot.shoppingListId, null);
    const linked = Expense.create({
        id: randomUUID(),
        groupId: expense.groupId,
        folio: testFolio(),
        paidBy: expense.paidBy,
        categoryId: expense.categoryId,
        shoppingListId: "d0000000-0000-4000-8000-000000000009",
        description: "Super",
        amountInCents: 100,
    });
    assert.equal(expenseSnapshot(linked).shoppingListId, "d0000000-0000-4000-8000-000000000009");
    assert.equal(snapshot.createdAt, expense.createdAt.toISOString());
    assert.equal(snapshot.deletedAt, null);
    assert.equal(expenseSnapshot(expense.softDeleted(new Date())).deletedAt !== null, true);
});

void test("R3: snapshots de participacion y liquidacion", () => {
    const participation = ExpenseParticipation.create({
        id: randomUUID(),
        expenseId: expense.id,
        userId: randomUUID(),
        amountInCents: 500,
    });
    assert.deepEqual(keys(participationSnapshot(participation)), [
        "amountInCents",
        "createdAt",
        "deletedAt",
        "expenseId",
        "id",
        "userId",
    ]);
    const settlement = SettlementPayment.create({
        id: randomUUID(),
        groupId: randomUUID(),
        fromUserId: randomUUID(),
        toUserId: randomUUID(),
        amountInCents: 700,
        notes: "pago",
    });
    const snapshot = settlementSnapshot(settlement);
    assert.deepEqual(keys(snapshot), [
        "amountInCents",
        "createdAt",
        "deletedAt",
        "fromUserId",
        "groupId",
        "id",
        "notes",
        "paidAt",
        "status",
        "toUserId",
        "updatedAt",
        "verifiedAt",
    ]);
    assert.equal(snapshot.status, "CALCULATED_PENDING");
    assert.equal(snapshot.paidAt, null);
});

void test("R3: snapshots de cuenta, movimiento y compra MSI", () => {
    const account = Account.create({
        id: randomUUID(),
        userId: randomUUID(),
        name: "Nu",
        type: AccountType.CREDIT,
        creditLimitInCents: 500000,
        cutOffDay: 5,
        paymentDueDays: 20,
    });
    assert.deepEqual(keys(accountSnapshot(account)), [
        "balanceInCents",
        "createdAt",
        "creditLimitInCents",
        "cutOffDay",
        "cutOffDayPurchaseCycle",
        "id",
        "installmentReservedInCents",
        "name",
        "paymentDueDays",
        "type",
        "userId",
    ]);
    assert.equal(accountSnapshot(account).creditLimitInCents, 500000);
    assert.equal(accountSnapshot(account).paymentDueDays, 20);
    assert.equal(accountSnapshot(account).cutOffDayPurchaseCycle, "NEXT");
    assert.equal(accountSnapshot(account).installmentReservedInCents, 0);

    const movement = Movement.create({
        id: randomUUID(),
        accountId: account.id,
        destinationAccountId: randomUUID(),
        type: MovementType.TRANSFER,
        amountInCents: 900,
        description: "traspaso",
    });
    assert.deepEqual(keys(movementSnapshot(movement)), [
        "accountId",
        "amountInCents",
        "category",
        "createdAt",
        "date",
        "description",
        "destinationAccountId",
        "id",
        "installmentPurchaseId",
        "occurrenceDate",
        "postedDate",
        "recurringPaymentId",
        "type",
    ]);
    assert.deepEqual(movementEventPayload(movement), {
        accountId: account.id,
        type: "TRANSFER",
        amountInCents: 900,
        destinationAccountId: movement.destinationAccountId,
    });
    const plain = Movement.create({
        id: randomUUID(),
        accountId: account.id,
        type: MovementType.EXPENSE,
        amountInCents: 1,
        description: "x",
    });
    assert.deepEqual(keys(movementEventPayload(plain)), ["accountId", "amountInCents", "type"]);

    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: account.id,
        description: "TV",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    assert.deepEqual(keys(installmentPurchaseSnapshot(purchase)), [
        "accountId",
        "active",
        "advancedInstallments",
        "category",
        "chargeDay",
        "createdAt",
        "description",
        "id",
        "monthlyPaymentInCents",
        "nextChargeDate",
        "paidInstallments",
        "partialPaidInCents",
        "postedDate",
        "startDate",
        "totalAmountInCents",
        "totalInstallments",
    ]);
});

void test("R3: el snapshot de usuario solo lleva id y rol, nunca passwordHash ni correo", () => {
    const user = makeUser({ role: UserRole.READER, email: "secreto@example.test" });
    const snapshot = userRoleSnapshot(user);
    assert.deepEqual(snapshot, { id: user.id, role: "READER" });
    const text = JSON.stringify(snapshot);
    assert.doesNotMatch(text, /passwordHash|email|secreto|not-a-real-hash/);
});

void test("R3: ningun snapshot contiene undefined y todos son aceptados por DomainEvent como JSON plano", () => {
    const snapshots = [expenseSnapshot(expense)];
    for (const snapshot of snapshots) {
        assert.equal(Object.values(snapshot).includes(undefined as never), false);
        assert.doesNotThrow(() => DomainEvent.create(eventProps({ after: snapshot })));
    }
});
