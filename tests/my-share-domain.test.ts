import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_EXPENSE_CATEGORIES, UTILITIES_CATEGORY_ID } from "../src/domain/expense-category-catalog.js";
import {
    MY_SHARE_ORIGINS,
    compareLines,
    expenseOrigin,
    netsByCounterparty,
    signedCents,
    summarizeMyShare,
} from "../src/domain/my-share.js";
import type { MyShareLine } from "../src/domain/my-share.js";

const A = "a0000000-0000-4000-8000-000000000001";
const B = "b0000000-0000-4000-8000-000000000002";
const C = "c0000000-0000-4000-8000-000000000003";

function line(overrides: Partial<MyShareLine>): MyShareLine {
    return {
        type: "expense",
        origin: "EXPENSE",
        refId: "r1",
        counterpartyUserId: B,
        direction: "owed_to_me",
        amountInCents: 100,
        description: "x",
        date: new Date("2026-12-01T00:00:00Z"),
        status: null,
        categoryId: null,
        shoppingListId: null,
        shoppingListName: null,
        ...overrides,
    };
}

void test("R7: expenseOrigin prefers the shopping list over the utilities category", () => {
    const list = "11111111-1111-4111-8111-111111111111";
    assert.equal(expenseOrigin({ shoppingListId: list, categoryId: UTILITIES_CATEGORY_ID }), "SHOPPING_LIST");
    assert.equal(expenseOrigin({ shoppingListId: list, categoryId: "x" }), "SHOPPING_LIST");
    assert.equal(expenseOrigin({ shoppingListId: null, categoryId: UTILITIES_CATEGORY_ID }), "UTILITY");
    assert.equal(expenseOrigin({ shoppingListId: null, categoryId: "other" }), "EXPENSE");
});

void test("R7: the utilities constant is the base Servicios category", () => {
    const base = BASE_EXPENSE_CATEGORIES.find((category) => category.id === UTILITIES_CATEGORY_ID);
    assert.equal(base?.name, "Servicios");
});

void test("R2: signedCents is positive when they owe me and negative when I owe", () => {
    assert.equal(signedCents({ direction: "owed_to_me", amountInCents: 700 }), 700);
    assert.equal(signedCents({ direction: "i_owe", amountInCents: 700 }), -700);
});

void test("R2, R3: opposite lines against the same person net out before splitting owed and owing", () => {
    const lines = [
        line({ refId: "1", direction: "owed_to_me", amountInCents: 1000 }),
        line({ refId: "2", direction: "i_owe", amountInCents: 400 }),
        line({ refId: "3", counterpartyUserId: C, direction: "i_owe", amountInCents: 250 }),
    ];
    const summary = summarizeMyShare(lines);
    assert.equal(summary.owedToMeInCents, 600);
    assert.equal(summary.iOweInCents, 250);
    assert.equal(summary.netInCents, 350);
    assert.deepEqual(summary.counterparties, [
        { userId: B, netInCents: 600 },
        { userId: C, netInCents: -250 },
    ]);
    assert.equal(netsByCounterparty(lines).get(B), 600);
});

void test("R3: a counterparty with zero net is omitted and ties order by userId ascending", () => {
    const summary = summarizeMyShare([
        line({ refId: "1", counterpartyUserId: C, amountInCents: 500 }),
        line({ refId: "2", counterpartyUserId: B, direction: "i_owe", amountInCents: 500 }),
        line({ refId: "3", counterpartyUserId: A, amountInCents: 300 }),
        line({ refId: "4", counterpartyUserId: A, direction: "i_owe", amountInCents: 300 }),
    ]);
    assert.deepEqual(
        summary.counterparties.map((row) => [row.userId, row.netInCents]),
        [
            [B, -500],
            [C, 500],
        ],
    );
    assert.equal(
        summary.counterparties.reduce((sum, row) => sum + row.netInCents, 0),
        summary.netInCents,
    );
});

void test("R4: byOrigin always has the six entries in fixed order with zeros", () => {
    const summary = summarizeMyShare([]);
    assert.deepEqual(
        summary.byOrigin.map((entry) => entry.origin),
        [...MY_SHARE_ORIGINS],
    );
    assert.deepEqual(MY_SHARE_ORIGINS, ["EXPENSE", "SHOPPING_LIST", "UTILITY", "HOUSEHOLD_DEBT", "LOAN", "PAYMENT"]);
    for (const entry of summary.byOrigin) {
        assert.deepEqual(entry, {
            origin: entry.origin,
            owedToMeInCents: 0,
            iOweInCents: 0,
            netInCents: 0,
            lineCount: 0,
        });
    }
    assert.equal(summary.netInCents, 0);
    assert.deepEqual(summary.counterparties, []);
});

void test("R2, R4, R7: numeric scenario of the design adds up to 4000 and per origin", () => {
    const lines: MyShareLine[] = [
        line({ type: "expense", refId: "rent", counterpartyUserId: B, amountInCents: 3000 }),
        line({ type: "expense", refId: "rent", counterpartyUserId: C, amountInCents: 3000 }),
        line({
            origin: "SHOPPING_LIST",
            refId: "groceries",
            counterpartyUserId: B,
            direction: "i_owe",
            amountInCents: 1500,
        }),
        line({ origin: "UTILITY", refId: "power", counterpartyUserId: C, direction: "i_owe", amountInCents: 1000 }),
        line({
            type: "household_debt",
            origin: "HOUSEHOLD_DEBT",
            refId: "debt",
            counterpartyUserId: C,
            amountInCents: 2000,
        }),
        line({
            type: "household_debt_collection",
            origin: "PAYMENT",
            refId: "collection",
            counterpartyUserId: C,
            direction: "i_owe",
            amountInCents: 500,
        }),
        line({
            type: "loan",
            origin: "LOAN",
            refId: "loan",
            counterpartyUserId: B,
            direction: "i_owe",
            amountInCents: 1000,
        }),
    ];
    const summary = summarizeMyShare(lines);
    assert.deepEqual(summary.counterparties, [
        { userId: C, netInCents: 3500 },
        { userId: B, netInCents: 500 },
    ]);
    assert.equal(summary.netInCents, 4000);
    assert.equal(summary.owedToMeInCents, 4000);
    assert.equal(summary.iOweInCents, 0);
    assert.deepEqual(
        summary.byOrigin.map((entry) => [entry.origin, entry.netInCents, entry.lineCount]),
        [
            ["EXPENSE", 6000, 2],
            ["SHOPPING_LIST", -1500, 1],
            ["UTILITY", -1000, 1],
            ["HOUSEHOLD_DEBT", 2000, 1],
            ["LOAN", -1000, 1],
            ["PAYMENT", -500, 1],
        ],
    );
    assert.equal(
        summary.byOrigin.reduce((sum, entry) => sum + entry.netInCents, 0),
        summary.netInCents,
    );
    const payment = summary.byOrigin[5];
    assert.deepEqual(payment, {
        origin: "PAYMENT",
        owedToMeInCents: 0,
        iOweInCents: 500,
        netInCents: -500,
        lineCount: 1,
    });
});

void test("R5: compareLines orders by date descending and breaks ties by type, refId and counterparty", () => {
    const newer = line({ refId: "z", date: new Date("2026-12-03T00:00:00Z") });
    const tieA = line({ type: "expense", refId: "m", counterpartyUserId: C });
    const tieB = line({ type: "expense", refId: "m", counterpartyUserId: B });
    const tieC = line({ type: "expense", refId: "n", counterpartyUserId: A });
    const tieD = line({ type: "loan", origin: "LOAN", refId: "a", counterpartyUserId: A });
    const sorted = [tieD, tieC, tieA, newer, tieB].sort(compareLines);
    assert.deepEqual(sorted, [newer, tieB, tieA, tieC, tieD]);
    assert.equal(compareLines(newer, { ...newer }), 0);
});
