import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BudgetExceededDetector } from "../src/application/realtime/budget-exceeded-detector.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Budget } from "../src/domain/entities/budget.js";
import { Expense } from "../src/domain/entities/expense.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { Money } from "../src/domain/value-objects/money.js";
import { InMemoryBudgetRepository } from "../src/infrastructure/memory/in-memory-budget-repository.js";
import { InMemoryExpenseRepository } from "../src/infrastructure/memory/in-memory-expense-repository.js";
import { makeEvent } from "./support/domain-events.js";

const GROUP = randomUUID();
const FOOD = randomUUID();
const OTHER = randomUUID();
const START = new Date("2026-12-01T00:00:00.000Z");
const END = new Date("2027-01-01T00:00:00.000Z");
const DAY = new Date("2026-12-10T12:00:00.000Z");

let folio = 0;
function expense(amountInCents: number, overrides: { categoryId?: string; date?: Date } = {}): Expense {
    folio += 1;
    return Expense.restore({
        id: randomUUID(),
        groupId: GROUP,
        folio,
        paidBy: randomUUID(),
        categoryId: overrides.categoryId ?? FOOD,
        shoppingListId: null,
        description: "gasto",
        notes: null,
        amount: Money.fromCents(amountInCents),
        date: overrides.date ?? DAY,
        createdAt: DAY,
        updatedAt: DAY,
        deletedAt: null,
    });
}

function snapshot(item: Expense) {
    return {
        id: item.id,
        groupId: item.groupId,
        categoryId: item.categoryId,
        amountInCents: item.amount.amountInCents,
        date: item.date.toISOString(),
        deletedAt: null,
    };
}

function stored(
    type: typeof DomainEventType.EXPENSE_CREATED | typeof DomainEventType.EXPENSE_UPDATED,
    after: Expense,
    before?: Expense,
): StoredDomainEvent {
    return {
        sequence: 1,
        event: makeEvent({
            type,
            groupId: GROUP,
            aggregateId: after.id,
            after: snapshot(after),
            before: before ? snapshot(before) : null,
        }),
    };
}

async function world(limitInCents: number, existing: Expense[] = []) {
    const budgets = new InMemoryBudgetRepository();
    const expenses = new InMemoryExpenseRepository();
    const budget = Budget.create({
        id: randomUUID(),
        groupId: GROUP,
        categoryId: FOOD,
        limitAmountInCents: limitInCents,
        periodStart: START,
        periodEnd: END,
        createdBy: randomUUID(),
    });
    await budgets.save(budget);
    for (const item of existing) await expenses.save(item);
    return { budget, budgets, expenses, detector: new BudgetExceededDetector(budgets, expenses) };
}

void test("un gasto que cruza el limite emite un aviso con presupuesto, limite y acumulado", async () => {
    const { budget, expenses, detector } = await world(1000, [expense(600)]);
    const crossing = expense(500);
    await expenses.save(crossing);

    const messages = await detector.detect(stored(DomainEventType.EXPENSE_CREATED, crossing));

    assert.equal(messages.length, 1);
    assert.equal(messages[0].type, "budget.exceeded");
    assert.equal(messages[0].groupId, GROUP);
    assert.deepEqual(messages[0].data, {
        budgetId: budget.id,
        categoryId: FOOD,
        limitAmountInCents: 1000,
        spentAmountInCents: 1100,
    });
});

void test("igualar el limite exacto no emite aviso", async () => {
    const { expenses, detector } = await world(1000, [expense(600)]);
    const equal = expense(400);
    await expenses.save(equal);

    assert.deepEqual(await detector.detect(stored(DomainEventType.EXPENSE_CREATED, equal)), []);
});

void test("si ya estaba superado antes del gasto no se vuelve a avisar", async () => {
    const { expenses, detector } = await world(1000, [expense(1200)]);
    const another = expense(50);
    await expenses.save(another);

    assert.deepEqual(await detector.detect(stored(DomainEventType.EXPENSE_CREATED, another)), []);
});

void test("un gasto fuera del periodo o de otra categoria no emite aviso", async () => {
    const { expenses, detector } = await world(1000, [expense(900)]);
    const late = expense(5000, { date: END });
    const early = expense(5000, { date: new Date("2026-11-30T23:59:59.999Z") });
    const unrelated = expense(5000, { categoryId: OTHER });
    for (const item of [late, early, unrelated]) {
        await expenses.save(item);
        assert.deepEqual(await detector.detect(stored(DomainEventType.EXPENSE_CREATED, item)), []);
    }
});

void test("un gasto en el instante de inicio del periodo cuenta y en el de fin no", async () => {
    const { expenses, detector } = await world(1000, [expense(900)]);
    const atStart = expense(200, { date: START });
    await expenses.save(atStart);

    assert.equal((await detector.detect(stored(DomainEventType.EXPENSE_CREATED, atStart))).length, 1);
});

void test("una edicion que sube el gasto por encima del limite avisa una vez", async () => {
    const original = expense(300);
    const { expenses, detector } = await world(1000, [expense(600), original]);
    const edited = Expense.restore({ ...original.toProps(), amount: Money.fromCents(500) });
    await expenses.save(edited);

    const messages = await detector.detect(stored(DomainEventType.EXPENSE_UPDATED, edited, original));

    assert.equal(messages.length, 1);
    assert.equal(messages[0].data.spentAmountInCents, 1100);
});

void test("una edicion que baja el gasto por debajo del limite no avisa", async () => {
    const original = expense(900);
    const { expenses, detector } = await world(1000, [expense(300), original]);
    const edited = Expense.restore({ ...original.toProps(), amount: Money.fromCents(100) });
    await expenses.save(edited);

    assert.deepEqual(await detector.detect(stored(DomainEventType.EXPENSE_UPDATED, edited, original)), []);
});

void test("una edicion que cambia de categoria hacia la del presupuesto cuenta desde cero", async () => {
    const original = expense(900, { categoryId: OTHER });
    const { expenses, detector } = await world(1000, [expense(300), original]);
    const edited = Expense.restore({ ...original.toProps(), categoryId: FOOD });
    await expenses.save(edited);

    assert.equal((await detector.detect(stored(DomainEventType.EXPENSE_UPDATED, edited, original))).length, 1);
});

void test("varios presupuestos del mismo periodo y categoria se evalúan por separado", async () => {
    const { budgets, expenses, detector } = await world(1000, [expense(600)]);
    await budgets.save(
        Budget.create({
            id: randomUUID(),
            groupId: GROUP,
            categoryId: FOOD,
            limitAmountInCents: 5000,
            periodStart: START,
            periodEnd: END,
            createdBy: randomUUID(),
        }),
    );
    const crossing = expense(500);
    await expenses.save(crossing);

    const messages = await detector.detect(stored(DomainEventType.EXPENSE_CREATED, crossing));

    assert.equal(messages.length, 1);
    assert.equal(messages[0].data.limitAmountInCents, 1000);
});

void test("un evento sin grupo o sin estado posterior no consulta nada", async () => {
    const detector = new BudgetExceededDetector(
        { findOverlapping: () => Promise.reject(new Error("no debe consultarse")) },
        { listByGroup: () => Promise.reject(new Error("no debe consultarse")) },
    );
    const personal = makeEvent({ type: DomainEventType.EXPENSE_CREATED, groupId: null, after: { id: "x" } });
    const deleted = makeEvent({ type: DomainEventType.EXPENSE_UPDATED, groupId: GROUP, after: null });

    assert.deepEqual(await detector.detect({ sequence: 1, event: personal }), []);
    assert.deepEqual(await detector.detect({ sequence: 2, event: deleted }), []);
});

void test("N101 R19: el aviso lleva el nombre vigente de la categoría del hogar", async () => {
    const { budgets, expenses } = await world(1000);
    const crossing = expense(1100);
    await expenses.save(crossing);
    const detector = new BudgetExceededDetector(budgets, expenses, {
        namesFor: (scope, ids) =>
            Promise.resolve(
                new Map("groupId" in scope && scope.groupId === GROUP ? [...ids].map((id) => [id, "Mascotas"]) : []),
            ),
    });

    const [message] = await detector.detect(stored(DomainEventType.EXPENSE_CREATED, crossing));

    assert.equal(message.data.categoryName, "Mascotas");
});
