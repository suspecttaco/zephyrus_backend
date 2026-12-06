import { test } from "node:test";
import assert from "node:assert/strict";
import type { MyShareLine } from "../src/domain/my-share.js";
import { summarizeMyShare } from "../src/domain/my-share.js";
import { serializeMyShareLine, serializeMyShareSummary } from "../src/presentation/serializers.js";

const B = "b0000000-0000-4000-8000-000000000002";
const date = new Date("2026-12-01T10:00:00.000Z");

const line: MyShareLine = {
    type: "household_debt",
    origin: "HOUSEHOLD_DEBT",
    refId: "r1",
    counterpartyUserId: B,
    direction: "owed_to_me",
    amountInCents: 2_000,
    description: "Concepto",
    date,
    status: "ACTIVE",
    categoryId: null,
    shoppingListId: null,
    shoppingListName: null,
};

void test("R6, R12: a serialized line has exactly the documented keys, ISO dates, explicit nulls and no notes or dispute reason", () => {
    const dto = serializeMyShareLine({ ...line, notes: "privada", disputeReason: "secreto" } as MyShareLine);
    assert.deepEqual(Object.keys(dto).sort(), [
        "amountInCents",
        "categoryId",
        "counterpartyUserId",
        "date",
        "description",
        "direction",
        "origin",
        "refId",
        "shoppingListId",
        "shoppingListName",
        "status",
        "type",
    ]);
    assert.equal(dto.date, date.toISOString());
    assert.deepEqual([dto.categoryId, dto.shoppingListId, dto.shoppingListName], [null, null, null]);
    assert.doesNotMatch(JSON.stringify(dto), /privada|secreto|notes|disputeReason/);
});

void test("R1, R4, R15: the summary has exactly the documented keys and ISO generatedAt", () => {
    const dto = serializeMyShareSummary({
        ...summarizeMyShare([line]),
        groupId: "g",
        userId: "u",
        pendingPayments: [{ debtorId: B, creditorId: "u", amountInCents: 2_000, role: "creditor" }],
        reconciled: true,
        generatedAt: date,
    });
    assert.deepEqual(Object.keys(dto).sort(), [
        "byOrigin",
        "counterparties",
        "generatedAt",
        "groupId",
        "iOweInCents",
        "netInCents",
        "owedToMeInCents",
        "pendingPayments",
        "reconciled",
        "userId",
    ]);
    assert.equal(dto.generatedAt, date.toISOString());
    assert.equal(dto.byOrigin.length, 6);
    assert.deepEqual(Object.keys(dto.byOrigin[0]).sort(), [
        "iOweInCents",
        "lineCount",
        "netInCents",
        "origin",
        "owedToMeInCents",
    ]);
    assert.deepEqual(Object.keys(dto.pendingPayments[0]).sort(), ["amountInCents", "creditorId", "debtorId", "role"]);
    assert.deepEqual(dto.counterparties, [{ userId: B, netInCents: 2_000 }]);
});
