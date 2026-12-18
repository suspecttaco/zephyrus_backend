import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainValidationError } from "../src/domain/errors.js";
import { safeSum } from "../src/application/safe-sum.js";
import { GetDashboardSummary } from "../src/application/use-cases/dashboard/get-dashboard-summary.js";
import type { MyShareDependencies } from "../src/application/use-cases/my-share/my-share-loader.js";
import { UserRole } from "../src/domain/enums.js";

void test("R18: safeSum adds safe integers and returns 0 for no values", () => {
    assert.equal(safeSum([1, 2, 3]), 6);
    assert.equal(safeSum([]), 0);
    assert.equal(safeSum([Number.MAX_SAFE_INTEGER, 0]), Number.MAX_SAFE_INTEGER);
});

void test("R18: a total beyond MAX_SAFE_INTEGER fails with the controlled domain error", () => {
    assert.throws(
        () => safeSum([Number.MAX_SAFE_INTEGER, 1]),
        (error: unknown) =>
            error instanceof DomainValidationError && error.message === "summary totals exceed the safe integer range",
    );
});

void test("R18: the dashboard fails with the controlled domain error when the personal debts total leaves the safe range", async () => {
    const zero = {
        incomeInCents: 0,
        expenseInCents: 0,
        transferInCents: 0,
        netInCents: 0,
        incomeCount: 0,
        expenseCount: 0,
        transferCount: 0,
    };
    const useCase = new GetDashboardSummary(
        {
            accounts: { findByUser: () => Promise.resolve([]) },
            installments: { findActiveByAccounts: () => Promise.resolve([]) },
            debts: { findActiveByCreditor: () => Promise.resolve([]) },
            users: { findById: () => Promise.resolve(null) },
            myShare: {
                groups: { findByUser: () => Promise.resolve([]) },
                memberships: { findByUser: () => Promise.resolve([]) },
            } as unknown as MyShareDependencies,
            cardCutoffs: { execute: () => Promise.resolve([]) },
            debtSummary: {
                execute: () =>
                    Promise.resolve({
                        totalRemainingInCents: Number.MAX_SAFE_INTEGER + 2,
                        dueNowInCents: 0,
                        count: 2,
                        byContact: [
                            {
                                contactId: "c1",
                                contactName: "Uno",
                                remainingInCents: Number.MAX_SAFE_INTEGER,
                                dueNowInCents: 0,
                                count: 1,
                                byAccount: [],
                                concepts: [],
                            },
                            {
                                contactId: "c2",
                                contactName: "Dos",
                                remainingInCents: 1,
                                dueNowInCents: 0,
                                count: 1,
                                byAccount: [],
                                concepts: [],
                            },
                        ],
                    }),
            },
            allMovements: {
                execute: () =>
                    Promise.resolve({ page: { items: [], total: 0 }, accountNames: new Map(), totals: zero }),
            },
            occurrences: { execute: () => Promise.resolve({ items: [], total: 0 }) },
        },
        () => new Date("2026-12-12T18:00:00.000Z"),
    );
    await assert.rejects(
        useCase.execute({ context: { ownerUserId: "u", role: UserRole.MEMBER }, recentLimit: 10, upcomingDays: 30 }),
        DomainValidationError,
    );
});
