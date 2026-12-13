import { test } from "node:test";
import assert from "node:assert/strict";
import {
    MY_SHARE_CONCEPTS,
    MY_SHARE_ORIGINS,
    breakdownByConcept,
    breakdownByCounterparty,
    conceptOfOrigin,
    netsByCounterparty,
} from "../src/domain/my-share.js";
import type { MyShareDirection, MyShareLine, MyShareOrigin } from "../src/domain/my-share.js";

function line(
    origin: MyShareOrigin,
    counterpartyUserId: string,
    direction: MyShareDirection,
    amountInCents: number,
): MyShareLine {
    return {
        type: "expense",
        origin,
        refId: `${origin}-${counterpartyUserId}-${String(amountInCents)}`,
        counterpartyUserId,
        direction,
        amountInCents,
        description: "x",
        date: new Date("2026-12-01T00:00:00Z"),
        status: null,
        categoryId: null,
        shoppingListId: null,
        shoppingListName: null,
    };
}

void test("R10: conceptOfOrigin maps every origin and every concept is reachable", () => {
    const mapped = MY_SHARE_ORIGINS.map((origin) => [origin, conceptOfOrigin(origin)]);
    assert.deepEqual(mapped, [
        ["EXPENSE", "HOUSEHOLD_EXPENSE"],
        ["SHOPPING_LIST", "HOUSEHOLD_EXPENSE"],
        ["UTILITY", "HOUSEHOLD_EXPENSE"],
        ["HOUSEHOLD_DEBT", "HOUSEHOLD_EXPENSE"],
        ["LOAN", "LOAN"],
        ["PAYMENT", "SETTLEMENT"],
    ]);
    assert.deepEqual([...new Set(mapped.map(([, concept]) => concept))].sort(), [...MY_SHARE_CONCEPTS].sort());
});

void test("R10: breakdownByConcept always returns the three concepts in fixed order, with zeros for empty input", () => {
    assert.deepEqual(breakdownByConcept([]), [
        { concept: "LOAN", owedToMeInCents: 0, iOweInCents: 0, netInCents: 0, lineCount: 0 },
        { concept: "HOUSEHOLD_EXPENSE", owedToMeInCents: 0, iOweInCents: 0, netInCents: 0, lineCount: 0 },
        { concept: "SETTLEMENT", owedToMeInCents: 0, iOweInCents: 0, netInCents: 0, lineCount: 0 },
    ]);
    assert.equal(breakdownByCounterparty([]).size, 0);
});

void test("R10: per counterparty the concept nets add up to the pair net, with loans and settlements in opposite sign", () => {
    const lines = [
        line("LOAN", "u1", "owed_to_me", 100_000),
        line("PAYMENT", "u1", "i_owe", 40_000),
        line("EXPENSE", "u1", "i_owe", 10_000),
        line("UTILITY", "u1", "i_owe", 5_000),
        line("SHOPPING_LIST", "u2", "owed_to_me", 700),
        line("HOUSEHOLD_DEBT", "u2", "i_owe", 200),
    ];
    const breakdown = breakdownByCounterparty(lines);
    const nets = netsByCounterparty(lines);
    assert.deepEqual([...breakdown.keys()].sort(), ["u1", "u2"]);
    for (const [userId, pair] of breakdown) {
        assert.equal(pair.netInCents, nets.get(userId));
        assert.equal(
            pair.byConcept.reduce((sum, row) => sum + row.netInCents, 0),
            pair.netInCents,
        );
    }
    assert.deepEqual(breakdown.get("u1")?.byConcept, [
        { concept: "LOAN", owedToMeInCents: 100_000, iOweInCents: 0, netInCents: 100_000, lineCount: 1 },
        { concept: "HOUSEHOLD_EXPENSE", owedToMeInCents: 0, iOweInCents: 15_000, netInCents: -15_000, lineCount: 2 },
        { concept: "SETTLEMENT", owedToMeInCents: 0, iOweInCents: 40_000, netInCents: -40_000, lineCount: 1 },
    ]);
    assert.equal(breakdown.get("u1")?.netInCents, 45_000);
});
