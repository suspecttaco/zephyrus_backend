import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpenseParticipation } from "../src/domain/entities/expense-participation.js";
import { Expense } from "../src/domain/entities/expense.js";
import { HouseholdDebtCollection } from "../src/domain/entities/household-debt-collection.js";
import { HouseholdDebt } from "../src/domain/entities/household-debt.js";
import { LoanPayment } from "../src/domain/entities/loan-payment.js";
import { Loan } from "../src/domain/entities/loan.js";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { LoanStatus, SettlementStatus } from "../src/domain/enums.js";
import { UTILITIES_CATEGORY_ID } from "../src/domain/expense-category-catalog.js";
import { buildLines } from "../src/application/use-cases/my-share/my-share-lines.js";
import type { MyShareSnapshot } from "../src/application/use-cases/my-share/my-share-lines.js";

const GROUP = "10000000-0000-4000-8000-000000000000";
const A = "a0000000-0000-4000-8000-000000000001";
const B = "b0000000-0000-4000-8000-000000000002";
const C = "c0000000-0000-4000-8000-000000000003";
const FOOD = "c0000000-0000-4000-8000-000000000001";
const LIST = "d0000000-0000-4000-8000-000000000009";
const AT = new Date("2026-12-01T10:00:00.000Z");
const DELETED_AT = new Date("2099-01-01T00:00:00.000Z");

let counter = 0;
const id = (): string => `e0000000-0000-4000-8000-${String((counter += 1)).padStart(12, "0")}`;

function empty(overrides: Partial<MyShareSnapshot> = {}): MyShareSnapshot {
    return {
        expenses: [],
        participations: new Map(),
        loans: [],
        loanPayments: [],
        debts: [],
        collections: [],
        settlements: [],
        shoppingListNames: new Map(),
        ...overrides,
    };
}

function expense(
    paidBy: string,
    shares: [string, number][],
    extra: Partial<Parameters<typeof Expense.create>[0]> = {},
) {
    const created = Expense.create({
        id: id(),
        groupId: GROUP,
        folio: 1,
        paidBy,
        categoryId: FOOD,
        description: "Super",
        amountInCents: Math.max(
            1,
            shares.reduce((sum, [, cents]) => sum + cents, 0),
        ),
        date: AT,
        ...extra,
    });
    const participations = shares.map(([userId, amountInCents]) =>
        ExpenseParticipation.create({ id: id(), expenseId: created.id, userId, amountInCents }),
    );
    return { expense: created, participations };
}

function withExpenses(...items: ReturnType<typeof expense>[]): MyShareSnapshot {
    return empty({
        expenses: items.map((item) => item.expense),
        participations: new Map(items.map((item) => [item.expense.id, item.participations])),
    });
}

function debt(creditor: string, debtor: string, amountInCents = 2_000) {
    return HouseholdDebt.create({
        id: id(),
        groupId: GROUP,
        expenseId: id(),
        creditorUserId: creditor,
        debtorUserId: debtor,
        createdBy: creditor,
        concept: "Concepto privado",
        notes: "nota privada",
        amountInCents,
        now: AT,
    });
}

const loan = (lender: string, borrower: string, amountInCents = 1_000) =>
    Loan.create({
        id: id(),
        groupId: GROUP,
        lenderId: lender,
        borrowerId: borrower,
        loanedAmountInCents: amountInCents,
        description: "Prestamo",
        now: AT,
    });

void test("R6: a payer gets one owed_to_me line per other participant and no line for its own implicit share", () => {
    const item = expense(A, [
        [A, 3_000],
        [B, 2_000],
        [C, 0],
    ]);
    const lines = buildLines(withExpenses(item), A);
    assert.deepEqual(
        lines.map((line) => [line.counterpartyUserId, line.direction, line.amountInCents, line.type, line.refId]),
        [[B, "owed_to_me", 2_000, "expense", item.expense.id]],
    );
});

void test("R6: unassigned share stays with the payer and creates no line", () => {
    const item = expense(A, [[B, 1_000]], { amountInCents: 3_000 });
    assert.deepEqual(
        buildLines(withExpenses(item), A).map((line) => line.amountInCents),
        [1_000],
    );
    assert.deepEqual(buildLines(withExpenses(item), C), []);
});

void test("R6: a participant owes the payer with one i_owe line carrying the sum of its shares", () => {
    const item = expense(A, [
        [B, 700],
        [B, 300],
        [C, 500],
    ]);
    const lines = buildLines(withExpenses(item), B);
    assert.equal(lines.length, 1);
    assert.deepEqual([lines[0].counterpartyUserId, lines[0].direction, lines[0].amountInCents], [A, "i_owe", 1_000]);
});

void test("R6, R12: an expense that does not involve the requester leaves no line", () => {
    const item = expense(A, [[B, 1_000]]);
    assert.deepEqual(buildLines(withExpenses(item), C), []);
});

void test("R6: deleted expenses and deleted participations do not count", () => {
    const live = expense(A, [[B, 1_000]]);
    const gone = expense(A, [[B, 4_000]]);
    const deleted = gone.expense.softDeleted(DELETED_AT);
    const half = expense(A, [
        [B, 500],
        [C, 700],
    ]);
    const participations = new Map([
        [live.expense.id, live.participations],
        [gone.expense.id, gone.participations],
        [half.expense.id, [half.participations[0], half.participations[1].softDeleted(DELETED_AT)]],
    ]);
    const snapshot = empty({ expenses: [live.expense, deleted, half.expense], participations });
    assert.deepEqual(
        buildLines(snapshot, A).map((line) => [line.refId, line.counterpartyUserId, line.amountInCents]),
        [
            [live.expense.id, B, 1_000],
            [half.expense.id, B, 500],
        ],
    );
});

void test("R7, R6: origin precedence and the list and category fields on expense lines", () => {
    const plain = expense(A, [[B, 100]]);
    const utility = expense(A, [[B, 200]], { categoryId: UTILITIES_CATEGORY_ID });
    const listed = expense(A, [[B, 300]], { shoppingListId: LIST, categoryId: UTILITIES_CATEGORY_ID });
    const snapshot = withExpenses(plain, utility, listed);
    const lines = buildLines({ ...snapshot, shoppingListNames: new Map([[LIST, "Despensa"]]) }, A);
    const byRef = new Map(lines.map((line) => [line.refId, line]));
    const plainLine = byRef.get(plain.expense.id);
    const utilityLine = byRef.get(utility.expense.id);
    const listedLine = byRef.get(listed.expense.id);
    assert.deepEqual(
        [plainLine?.origin, plainLine?.shoppingListId, plainLine?.shoppingListName, plainLine?.categoryId],
        ["EXPENSE", null, null, FOOD],
    );
    assert.deepEqual(
        [utilityLine?.origin, utilityLine?.shoppingListId, utilityLine?.categoryId],
        ["UTILITY", null, UTILITIES_CATEGORY_ID],
    );
    assert.deepEqual(
        [listedLine?.origin, listedLine?.shoppingListId, listedLine?.shoppingListName],
        ["SHOPPING_LIST", LIST, "Despensa"],
    );
    assert.equal(plainLine?.status, null);
});

void test("R6: a linked list missing from the names map still yields SHOPPING_LIST with a null name", () => {
    const listed = expense(A, [[B, 300]], { shoppingListId: LIST });
    const [line] = buildLines(withExpenses(listed), A);
    assert.deepEqual([line.origin, line.shoppingListId, line.shoppingListName], ["SHOPPING_LIST", LIST, null]);
});

void test("R6: household debt lines for creditor (owed_to_me) and debtor (i_owe) carry concept and status", () => {
    const item = debt(A, B, 2_000);
    const asCreditor = buildLines(empty({ debts: [item] }), A);
    const asDebtor = buildLines(empty({ debts: [item] }), B);
    assert.deepEqual(
        asCreditor.map((line) => [line.type, line.origin, line.direction, line.counterpartyUserId, line.amountInCents]),
        [["household_debt", "HOUSEHOLD_DEBT", "owed_to_me", B, 2_000]],
    );
    assert.deepEqual(
        asDebtor.map((line) => [line.direction, line.counterpartyUserId, line.description, line.status]),
        [["i_owe", A, "Concepto privado", "ACTIVE"]],
    );
    assert.equal(asCreditor[0].categoryId, null);
});

void test("R6, R12: a debt between two other members leaves no line", () => {
    assert.deepEqual(buildLines(empty({ debts: [debt(B, C)] }), A), []);
});

void test("R6: DISPUTED and SETTLED debts still count with the original amount", () => {
    const disputed = debt(A, B, 1_000).dispute("no coincide", AT);
    const settled = debt(A, C, 500).applyCollection(500, AT);
    const lines = buildLines(empty({ debts: [disputed, settled] }), A);
    assert.deepEqual(
        lines.map((line) => [line.status, line.amountInCents]),
        [
            ["DISPUTED", 1_000],
            ["SETTLED", 500],
        ],
    );
});

void test("R6: a CANCELLED debt leaves no line (its effect on the ledger is zero)", () => {
    const cancelled = debt(A, B, 2_000).cancel(AT);
    assert.equal(cancelled.status, "CANCELLED");
    assert.deepEqual(buildLines(empty({ debts: [cancelled] }), A), []);
    assert.deepEqual(buildLines(empty({ debts: [cancelled] }), B), []);
});

void test("R6: a collection is a PAYMENT line opposite to the debt for creditor and debtor", () => {
    const item = debt(A, B, 2_000);
    const collection = HouseholdDebtCollection.create({
        id: id(),
        debtId: item.id,
        groupId: GROUP,
        amountInCents: 500,
        remainingAfterInCents: 1_500,
        collectedBy: A,
        now: new Date(AT.getTime() + 5_000),
    });
    const snapshot = empty({ debts: [item], collections: [collection] });
    const creditorLine = buildLines(snapshot, A).find((line) => line.type === "household_debt_collection");
    const debtorLine = buildLines(snapshot, B).find((line) => line.type === "household_debt_collection");
    assert.deepEqual(
        [creditorLine?.origin, creditorLine?.direction, creditorLine?.amountInCents, creditorLine?.description],
        ["PAYMENT", "i_owe", 500, "Concepto privado"],
    );
    assert.deepEqual([debtorLine?.direction, debtorLine?.counterpartyUserId], ["owed_to_me", A]);
    assert.equal(buildLines(snapshot, C).length, 0);
});

void test("R6: a loan is owed_to_me for the lender and i_owe for the borrower, in any status", () => {
    const active = loan(A, B, 1_000);
    const paid = Loan.restore({
        ...loan(A, C, 700).toProps(),
        status: LoanStatus.PAID,
        remainingInCents: 0,
        settledAt: AT,
        settledBy: A,
    });
    const snapshot = empty({ loans: [active, paid] });
    assert.deepEqual(
        buildLines(snapshot, A).map((line) => [line.origin, line.direction, line.counterpartyUserId, line.status]),
        [
            ["LOAN", "owed_to_me", B, "ACTIVE"],
            ["LOAN", "owed_to_me", C, "PAID"],
        ],
    );
    assert.deepEqual(
        buildLines(snapshot, B).map((line) => [line.direction, line.counterpartyUserId, line.amountInCents]),
        [["i_owe", A, 1_000]],
    );
});

void test("R6: a loan payment (liquidation included) is a PAYMENT line opposite to the loan", () => {
    const item = loan(A, B, 1_000);
    const payment = LoanPayment.create({
        id: id(),
        loanId: item.id,
        groupId: GROUP,
        amountInCents: 400,
        paidBy: B,
        remainingAfterInCents: 600,
        now: new Date(AT.getTime() + 1_000),
    });
    const snapshot = empty({ loans: [item], loanPayments: [payment] });
    const lenderLine = buildLines(snapshot, A).find((line) => line.type === "loan_payment");
    const borrowerLine = buildLines(snapshot, B).find((line) => line.type === "loan_payment");
    assert.deepEqual(
        [lenderLine?.origin, lenderLine?.direction, lenderLine?.amountInCents, lenderLine?.counterpartyUserId],
        ["PAYMENT", "i_owe", 400, B],
    );
    assert.deepEqual([borrowerLine?.direction, borrowerLine?.counterpartyUserId], ["owed_to_me", A]);
    assert.deepEqual(buildLines(snapshot, C), []);
});

function verified(from: string, to: string, amountInCents: number): SettlementPayment {
    return SettlementPayment.create({ id: id(), groupId: GROUP, fromUserId: from, toUserId: to, amountInCents }).with({
        status: SettlementStatus.VERIFIED_SETTLED,
        paidAt: AT,
        verifiedAt: AT,
    });
}

void test("R6: a verified settlement reduces what the payer owes and what the receiver is owed", () => {
    const item = verified(B, A, 800);
    const snapshot = empty({ settlements: [item] });
    const receiver = buildLines(snapshot, A);
    const payer = buildLines(snapshot, B);
    assert.deepEqual(
        receiver.map((line) => [line.type, line.origin, line.direction, line.counterpartyUserId, line.amountInCents]),
        [["settlement", "PAYMENT", "i_owe", B, 800]],
    );
    assert.deepEqual(
        payer.map((line) => [line.direction, line.counterpartyUserId]),
        [["owed_to_me", A]],
    );
    assert.deepEqual(buildLines(snapshot, C), []);
});

void test("R6: unverified or deleted settlements leave no line", () => {
    const pending = SettlementPayment.create({
        id: id(),
        groupId: GROUP,
        fromUserId: B,
        toUserId: A,
        amountInCents: 500,
    });
    const deleted = verified(B, A, 900).softDeleted(DELETED_AT);
    assert.deepEqual(buildLines(empty({ settlements: [pending, deleted] }), A), []);
});

void test("R7: the non-expense sources carry their own origin", () => {
    const item = debt(A, B);
    const lent = loan(A, C);
    const snapshot = empty({ debts: [item], loans: [lent], settlements: [verified(B, A, 100)] });
    assert.deepEqual(
        buildLines(snapshot, A)
            .map((line) => line.origin)
            .sort(),
        ["HOUSEHOLD_DEBT", "LOAN", "PAYMENT"],
    );
});
