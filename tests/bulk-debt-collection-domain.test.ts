import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateCollection, inCollectionOrder, isOverdue } from "../src/domain/debt-allocation.js";
import type { AllocationCandidate } from "../src/domain/debt-allocation.js";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { PersonalDebtOrigin } from "../src/domain/enums.js";
import { candidateOf } from "../src/application/use-cases/personal-debts/contact-receivable.js";

const TODAY = { year: 2027, month: 1, day: 10 };
const civil = (day: number) => ({ year: 2027, month: 1, day });

const candidate = (
    debtId: string,
    day: number,
    remainingInCents: number,
    extra: Partial<AllocationCandidate> = {},
): AllocationCandidate => ({
    debtId,
    date: new Date(Date.UTC(2026, 11, day)),
    dueDate: null,
    remainingInCents,
    dueNowInCents: remainingInCents,
    ...extra,
});

const ids = (debts: readonly AllocationCandidate[]) => debts.map((debt) => debt.debtId);
const sum = (allocation: Map<string, number>) => [...allocation.values()].reduce((a, b) => a + b, 0);

void test("R2: vencidas primero por dueDate, luego por fecha e id; hoy no cuenta como vencida", () => {
    const debts = [
        candidate("f", 3, 10),
        candidate("e", 2, 10),
        candidate("d", 2, 10),
        candidate("today", 1, 10, { dueDate: civil(10) }),
        candidate("late", 9, 10, { dueDate: civil(8) }),
        candidate("later", 1, 10, { dueDate: civil(9) }),
        candidate("tie", 5, 10, { dueDate: civil(8) }),
    ];
    assert.deepEqual(ids(inCollectionOrder(debts, TODAY)), ["tie", "late", "later", "today", "d", "e", "f"]);
    assert.equal(isOverdue(civil(10), TODAY), false);
    assert.equal(isOverdue(civil(9), TODAY), true);
    assert.equal(isOverdue(null, TODAY), false);
});

void test("R5/R7: dos pasadas: lo exigible de todas antes que las cuotas futuras, con suma exacta", () => {
    const ordered = [
        candidate("a", 1, 100, { dueNowInCents: 30 }),
        candidate("b", 2, 50, { dueNowInCents: 0 }),
        candidate("c", 3, 40),
    ];
    assert.deepEqual([...allocateCollection(ordered, 20)], [["a", 20]]);
    assert.deepEqual(
        [...allocateCollection(ordered, 70)],
        [
            ["a", 30],
            ["c", 40],
        ],
    );
    const beyondDue = allocateCollection(ordered, 151);
    assert.deepEqual(Object.fromEntries(beyondDue), { a: 100, c: 40, b: 11 });
    assert.equal(sum(beyondDue), 151);
    assert.deepEqual(Object.fromEntries(allocateCollection(ordered, 190)), { a: 100, b: 50, c: 40 });
});

void test("R7: con cuotas cargadas y adelantadas, cobrar el exigible deja el exigible en cero", () => {
    const debt = PersonalDebt.create({
        id: "11111111-1111-4111-8111-111111111111",
        creditorUserId: "22222222-2222-4222-8222-222222222222",
        contactId: "33333333-3333-4333-8333-333333333333",
        concept: "Laptop",
        amountInCents: 1_000,
        origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
        purchaseId: "44444444-4444-4444-8444-444444444444",
        creditorAccountId: "55555555-5555-4555-8555-555555555555",
        date: new Date(),
        installmentCount: 10,
        chargedInstallments: 2,
        advancedInstallments: 3,
    });
    const row = candidateOf(debt);
    assert.equal(row.dueNowInCents, 500);
    const paid = debt.applyCollection(allocateCollection([row], 500).get(debt.id) ?? 0, new Date());
    assert.equal(paid.dueNowInCents, 0);
    assert.equal(paid.remainingInCents, 500);
});
