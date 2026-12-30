import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { OwnCategory } from "../../src/domain/category-list.js";
import { Account } from "../../src/domain/entities/account.js";
import { Budget } from "../../src/domain/entities/budget.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { AccountType, MovementType, RecurringFrequency } from "../../src/domain/enums.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { OTHERS_CATEGORY_ID } from "../../src/domain/expense-category-catalog.js";
import { testFolio } from "../support/folio.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 29, 10, minute));
const WINDOW = { from: new Date("2000-01-01T00:00:00Z"), to: new Date("2100-01-01T00:00:00Z") };

function own(fields: Partial<OwnCategory> = {}): OwnCategory {
    return {
        id: randomUUID(),
        userId: null,
        groupId: DEMO_GROUP_ID,
        base: null,
        name: "Mascotas",
        archivedAt: null,
        createdAt: at(0),
        updatedAt: at(0),
        ...fields,
    };
}

export function defineOwnCategoryRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`own category repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const expense = (categoryId: string, customCategory: boolean): Expense =>
            Expense.create({
                id: randomUUID(),
                groupId: DEMO_GROUP_ID,
                folio: testFolio(),
                paidBy: DEMO_USER_ID,
                categoryId,
                customCategory,
                description: "Compra",
                amountInCents: 700,
            });

        void test("N101 R4, R24: cada ámbito ve solo sus filas, en orden de creación, y se actualizan y borran", () =>
            withRepos(async ({ ownCategoryRepository: store }) => {
                const first = own({ name: "Uno" });
                const second = own({ name: "Dos", createdAt: at(1) });
                const personal = own({ groupId: null, userId: DEMO_USER_ID, name: "Uno" });
                for (const category of [first, second, personal]) await store.save(category);
                assert.deepEqual(await store.listByScope({ groupId: DEMO_GROUP_ID }), [first, second]);
                assert.deepEqual(await store.listByScope({ userId: DEMO_USER_ID }), [personal]);
                assert.deepEqual(await store.listByScope({ groupId: randomUUID() }), []);

                const archived = { ...first, name: "Primero", archivedAt: at(5), updatedAt: at(5) };
                await store.save(archived);
                await store.delete(second.id);
                assert.deepEqual(await store.listByScope({ groupId: DEMO_GROUP_ID }), [archived]);
                await store.deleteByUser(DEMO_USER_ID);
                assert.deepEqual(await store.listByScope({ userId: DEMO_USER_ID }), []);
                assert.equal((await store.listByScope({ groupId: DEMO_GROUP_ID })).length, 1);
            }));

        void test("N101 R10, R24: el nombre y la predeterminada son únicos dentro del ámbito", () =>
            withRepos(async ({ ownCategoryRepository: store }) => {
                await store.save(own({ name: "Mascotas" }));
                await store.save(own({ base: FIXTURE_CATEGORY_ID, name: null }));
                await assert.rejects(store.save(own({ name: "MASCOTAS" })), UniqueConstraintViolationError);
                await assert.rejects(
                    store.save(own({ base: FIXTURE_CATEGORY_ID, name: null })),
                    UniqueConstraintViolationError,
                );
                await store.save(own({ groupId: null, userId: DEMO_USER_ID, name: "Mascotas" }));
                await store.save(own({ base: randomUUID(), name: null }));
            }));

        void test("N101 R11, R17, R24: los registros devuelven la categoría propia y no cuentan como Otros", () =>
            withRepos(async (repos) => {
                const category = own();
                const unused = own({ name: "Sin uso" });
                await repos.ownCategoryRepository.save(category);
                await repos.ownCategoryRepository.save(unused);
                // El respaldo de PostgreSQL vacía el catálogo sembrado; «Otros» es la columna antigua de una propia.
                if (!(await repos.expenseCategoryRepository.findById(OTHERS_CATEGORY_ID))) {
                    await repos.expenseCategoryRepository.save(
                        ExpenseCategory.create({ id: OTHERS_CATEGORY_ID, name: "Otros" }),
                    );
                }
                const custom = expense(category.id, true);
                const others = expense(OTHERS_CATEGORY_ID, false);
                await repos.expenseRepository.save(custom);
                await repos.expenseRepository.save(others);

                const stored = await repos.expenseRepository.findById(custom.id);
                assert.deepEqual([stored?.categoryId, stored?.customCategory], [category.id, true]);
                const byCategory = async (categoryId: string): Promise<string[]> =>
                    (await repos.expenseRepository.search({ categoryId, page: 1, limit: 10 })).items.map(
                        (item) => item.id,
                    );
                assert.deepEqual(await byCategory(category.id), [custom.id]);
                assert.deepEqual(await byCategory(OTHERS_CATEGORY_ID), [others.id]);
                const facts = await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, WINDOW, 10);
                assert.deepEqual(facts.map((fact) => fact.categoryId).sort(), [category.id, OTHERS_CATEGORY_ID].sort());

                const budget = Budget.create({
                    id: randomUUID(),
                    groupId: DEMO_GROUP_ID,
                    categoryId: unused.id,
                    customCategory: true,
                    createdBy: DEMO_USER_ID,
                    limitAmountInCents: 100,
                    periodStart: at(0),
                    periodEnd: at(9),
                });
                assert.equal(await repos.ownCategoryRepository.isReferenced(unused.id), false);
                await repos.budgetRepository.save(budget);
                assert.equal(await repos.ownCategoryRepository.isReferenced(unused.id), true);
                const overlapping = await repos.budgetRepository.findOverlapping(
                    DEMO_GROUP_ID,
                    unused.id,
                    at(0),
                    at(9),
                );
                assert.deepEqual(
                    overlapping.map((item) => [item.id, item.categoryId, item.customCategory]),
                    [[budget.id, unused.id, true]],
                );
                assert.equal(
                    (await repos.budgetRepository.findOverlapping(DEMO_GROUP_ID, OTHERS_CATEGORY_ID, at(0), at(9)))
                        .length,
                    0,
                );
                await repos.expenseRepository.softDelete(custom.id, new Date());
                assert.equal(await repos.ownCategoryRepository.isReferenced(category.id), true);
            }));

        void test("N101 R11, R14, R17, R24: movimientos y recurrentes devuelven la propia y «Otro» no la incluye", () =>
            withRepos(async (repos) => {
                const store = repos.ownCategoryRepository;
                const inMovement = own({ groupId: null, userId: DEMO_USER_ID, name: "Gimnasio" });
                const inPayment = own({ groupId: null, userId: DEMO_USER_ID, name: "Viajes", createdAt: at(1) });
                await store.save(inMovement);
                await store.save(inPayment);
                const account = Account.create({
                    id: randomUUID(),
                    userId: DEMO_USER_ID,
                    name: "Efectivo",
                    type: AccountType.CASH,
                });
                await repos.accountRepository.save(account);
                assert.equal(await store.isReferenced(inMovement.id), false);
                const movement = (category: string): Movement =>
                    Movement.create({
                        id: randomUUID(),
                        accountId: account.id,
                        type: MovementType.EXPENSE,
                        amountInCents: 100,
                        category,
                        description: "Compra",
                        date: at(2),
                    });
                const custom = movement(inMovement.id);
                const others = movement("OTHER");
                await repos.movementRepository.save(custom);
                await repos.movementRepository.save(others);
                assert.equal(await store.isReferenced(inMovement.id), true);
                assert.equal((await repos.movementRepository.findById(custom.id))?.category, inMovement.id);
                const movements = async (category: string): Promise<string[]> =>
                    (await repos.movementRepository.search(account.id, { category, page: 1, limit: 10 })).items.map(
                        (item) => item.id,
                    );
                assert.deepEqual(await movements(inMovement.id), [custom.id]);
                assert.deepEqual(await movements("OTHER"), [others.id]);
                const facts = await repos.reportDataRepository.movementFacts([account.id], WINDOW, 10);
                assert.deepEqual(facts.map((fact) => fact.category).sort(), [inMovement.id, "OTHER"].sort());

                const payment = RecurringPayment.create({
                    id: randomUUID(),
                    userId: DEMO_USER_ID,
                    name: "Cuota",
                    amountInCents: 100,
                    frequency: RecurringFrequency.MONTHLY,
                    payDay: 5,
                    payMonth: null,
                    startDate: { year: 2026, month: 12, day: 1 },
                    accountId: account.id,
                    category: inPayment.id,
                    processingDays: 0,
                });
                assert.equal(await store.isReferenced(inPayment.id), false);
                await repos.recurringPaymentRepository.save(payment);
                assert.equal(await store.isReferenced(inPayment.id), true);
                const payments = async (category: string): Promise<string[]> =>
                    (
                        await repos.recurringPaymentRepository.search({
                            userId: DEMO_USER_ID,
                            category,
                            page: 1,
                            limit: 10,
                        })
                    ).items.map((item) => item.category ?? "");
                assert.deepEqual(await payments(inPayment.id), [inPayment.id]);
                assert.deepEqual(await payments("OTHER"), []);
                await repos.recurringPaymentRepository.save(
                    payment.update({ ...payment.toProps(), amountInCents: 100, category: "OTHER" }),
                );
                assert.equal(await store.isReferenced(inPayment.id), false);
                assert.deepEqual(await payments("OTHER"), ["OTHER"]);
            }));
    });
}
