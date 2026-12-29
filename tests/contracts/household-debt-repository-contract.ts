import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../../src/domain/entities/user.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { HouseholdDebt } from "../../src/domain/entities/household-debt.js";
import { HouseholdDebtCollection } from "../../src/domain/entities/household-debt-collection.js";
import { HouseholdDebtStatus } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { testFolio } from "../support/folio.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

export const THIRD_USER_ID = "33333333-3333-4333-8333-333333333333";
export const FOURTH_USER_ID = "44444444-4444-4444-8444-444444444444";

export async function seedDebtWorld(repos: ContractRepositories) {
    for (const [index, id] of [THIRD_USER_ID, FOURTH_USER_ID].entries()) {
        await repos.userRepository.save(
            User.create({ id, email: `debt${String(index)}@example.test`, passwordHash: "opaque-hash", name: "Debt" }),
        );
    }
    const expense = async (paidBy = DEMO_USER_ID, cents = 10_000): Promise<Expense> => {
        const created = Expense.create({
            id: randomUUID(),
            groupId: DEMO_GROUP_ID,
            folio: testFolio(),
            paidBy,
            categoryId: FIXTURE_CATEGORY_ID,
            description: "Compra",
            amountInCents: cents,
        });
        await repos.expenseRepository.save(created);
        return created;
    };
    const debtOn = (expenseId: string, overrides: Partial<Parameters<typeof HouseholdDebt.create>[0]> = {}) =>
        HouseholdDebt.create({
            id: randomUUID(),
            groupId: DEMO_GROUP_ID,
            expenseId,
            creditorUserId: DEMO_USER_ID,
            debtorUserId: OTHER_USER_ID,
            createdBy: DEMO_USER_ID,
            concept: "Cena",
            amountInCents: 3_000,
            now: at(1),
            ...overrides,
        });
    return { expense, debtOn };
}

export function defineHouseholdDebtRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`household debt repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("N65 R11, R19: la fecha de vencimiento se guarda, se cambia y se quita", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const debt = world.debtOn((await world.expense()).id, {
                    dueDate: { year: 2026, month: 12, day: 31 },
                });
                const stored = async () => (await repos.householdDebtRepository.findById(debt.id))?.dueDate;
                await repos.householdDebtRepository.save(debt);
                assert.deepEqual(await stored(), { year: 2026, month: 12, day: 31 });
                await repos.householdDebtRepository.save(debt.withDueDate({ year: 2027, month: 1, day: 1 }, at(5)));
                assert.deepEqual(await stored(), { year: 2027, month: 1, day: 1 });
                await repos.householdDebtRepository.save(debt.withDueDate(null, at(6)));
                assert.equal(await stored(), null);
            }));

        void test("R22: save y findById conservan todos los campos, incluida la disputa y la clave de idempotencia", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const plain = world.debtOn(expense.id, {
                    idempotencyKey: "clave-12345678",
                    fingerprint: "abc",
                    notes: "notas",
                });
                const disputed = world
                    .debtOn(expense.id, { debtorUserId: DEMO_USER_ID, creditorUserId: OTHER_USER_ID })
                    .applyCollection(500, at(2))
                    .dispute("motivo", at(3));
                for (const debt of [plain, disputed]) {
                    await repos.householdDebtRepository.save(debt);
                    assert.deepEqual(
                        (await repos.householdDebtRepository.findById(debt.id))?.toProps(),
                        debt.toProps(),
                    );
                }
                const next = disputed.withdrawDispute(at(4));
                await repos.householdDebtRepository.save(next);
                assert.deepEqual(
                    (await repos.householdDebtRepository.findById(disputed.id))?.toProps(),
                    next.toProps(),
                );
                assert.equal(await repos.householdDebtRepository.findById(randomUUID()), null);
            }));

        void test("R22: save no cambia los campos inmutables de una deuda existente", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const debt = world.debtOn((await world.expense()).id);
                await repos.householdDebtRepository.save(debt);
                const props = debt.applyCollection(1_000, at(2)).toProps();
                await repos.householdDebtRepository.save(
                    HouseholdDebt.restore({ ...props, concept: "otro", amountInCents: 3_000 }),
                );
                const stored = await repos.householdDebtRepository.findById(debt.id);
                assert.equal(stored?.concept, "Cena");
                assert.equal(stored.collectedInCents, 1_000);
            }));

        void test("R16/R22: la clave de idempotencia es unica por actor; otro actor puede reutilizarla", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const first = world.debtOn(expense.id, { idempotencyKey: "clave-12345678", fingerprint: "a" });
                await repos.householdDebtRepository.save(first);
                const duplicate = world.debtOn(expense.id, {
                    debtorUserId: DEMO_USER_ID,
                    creditorUserId: OTHER_USER_ID,
                    idempotencyKey: "clave-12345678",
                    fingerprint: "a",
                });
                await assert.rejects(repos.householdDebtRepository.save(duplicate), UniqueConstraintViolationError);
                const other = world.debtOn(expense.id, {
                    createdBy: OTHER_USER_ID,
                    debtorUserId: DEMO_USER_ID,
                    creditorUserId: OTHER_USER_ID,
                    idempotencyKey: "clave-12345678",
                    fingerprint: "a",
                });
                await repos.householdDebtRepository.save(other);
                assert.equal(
                    (await repos.householdDebtRepository.findByIdempotencyKey(DEMO_USER_ID, "clave-12345678"))?.id,
                    first.id,
                );
                assert.equal(
                    (await repos.householdDebtRepository.findByIdempotencyKey(OTHER_USER_ID, "clave-12345678"))?.id,
                    other.id,
                );
                assert.equal(
                    await repos.householdDebtRepository.findByIdempotencyKey(DEMO_USER_ID, "no-existe-123"),
                    null,
                );
            }));

        void test("R4/R22: un gasto admite una sola deuda por deudor salvo las anuladas", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const first = world.debtOn(expense.id);
                await repos.householdDebtRepository.save(first);
                await assert.rejects(
                    repos.householdDebtRepository.save(world.debtOn(expense.id)),
                    UniqueConstraintViolationError,
                );
                await repos.householdDebtRepository.save(first.cancel(at(2)));
                await repos.householdDebtRepository.save(world.debtOn(expense.id));
            }));

        void test("R4/R14: sumOpenByExpense cuenta todo salvo anuladas; findByExpenseIds trae todas", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const empty = await world.expense();
                const active = world.debtOn(expense.id, { amountInCents: 1_000 });
                const cancelled = world.debtOn(expense.id, {
                    debtorUserId: THIRD_USER_ID,
                    amountInCents: 2_000,
                });
                const settled = world.debtOn(expense.id, {
                    debtorUserId: FOURTH_USER_ID,
                    amountInCents: 500,
                });
                for (const debt of [active, cancelled.cancel(at(2)), settled.applyCollection(500, at(2))]) {
                    await repos.householdDebtRepository.save(debt);
                }
                const stored = await repos.householdDebtRepository.findByExpenseIds([expense.id, empty.id]);
                assert.equal(await repos.householdDebtRepository.sumOpenByExpense(empty.id), 0);
                assert.equal(await repos.householdDebtRepository.sumOpenByExpense(expense.id), 1_500);
                assert.equal(stored.length, 3);
                assert.deepEqual(await repos.householdDebtRepository.findByExpenseIds([]), []);
            }));

        void test("R6/R7: search respeta visibleTo, filtros, orden y paginacion", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const mine = world.debtOn((await world.expense()).id, {
                    concept: "mia",
                    amountInCents: 1_000,
                    now: at(1),
                });
                const theirs = world.debtOn((await world.expense(OTHER_USER_ID)).id, {
                    concept: "suya",
                    amountInCents: 2_000,
                    creditorUserId: OTHER_USER_ID,
                    debtorUserId: DEMO_USER_ID,
                    createdBy: OTHER_USER_ID,
                    now: at(2),
                });
                const third = THIRD_USER_ID;
                const unrelated = world.debtOn((await world.expense(OTHER_USER_ID)).id, {
                    concept: "ajena",
                    amountInCents: 500,
                    creditorUserId: OTHER_USER_ID,
                    debtorUserId: third,
                    createdBy: OTHER_USER_ID,
                    now: at(3),
                });
                for (const debt of [mine, theirs, unrelated]) await repos.householdDebtRepository.save(debt);
                const base = { ...PAGE, groupId: DEMO_GROUP_ID, sortBy: "createdAt", order: "asc" } as const;
                const concepts = async (query: Partial<Parameters<typeof repos.householdDebtRepository.search>[0]>) =>
                    (
                        await repos.householdDebtRepository.search({
                            ...base,
                            visibleTo: { userId: DEMO_USER_ID, manager: false },
                            ...query,
                        })
                    ).items.map((debt) => debt.concept);
                assert.deepEqual(await concepts({}), ["mia", "suya"]);
                assert.deepEqual(await concepts({ visibleTo: { userId: DEMO_USER_ID, manager: true } }), [
                    "mia",
                    "suya",
                    "ajena",
                ]);
                assert.deepEqual(await concepts({ role: "creditor" }), ["mia"]);
                assert.deepEqual(await concepts({ role: "debtor" }), ["suya"]);
                assert.deepEqual(await concepts({ visibleTo: { userId: third, manager: false } }), ["ajena"]);
                assert.deepEqual(await concepts({ status: HouseholdDebtStatus.SETTLED }), []);
                assert.deepEqual(await concepts({ expenseId: mine.expenseId }), ["mia"]);
                assert.deepEqual(await concepts({ debtorId: DEMO_USER_ID }), ["suya"]);
                assert.deepEqual(await concepts({ creditorId: DEMO_USER_ID }), ["mia"]);
                assert.deepEqual(await concepts({ sortBy: "amountInCents", order: "desc" }), ["suya", "mia"]);
                assert.deepEqual(await concepts({ from: at(2), to: at(3) }), ["suya"]);
                const page = await repos.householdDebtRepository.search({
                    ...base,
                    visibleTo: { userId: DEMO_USER_ID, manager: true },
                    page: 2,
                    limit: 2,
                });
                assert.deepEqual([page.total, page.items.map((debt) => debt.concept)], [3, ["ajena"]]);
            }));

        void test("R12/R14: conteos, existencias y agregados solo cuentan ACTIVE y DISPUTED", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const open = world.debtOn(expense.id, { amountInCents: 1_000 }).applyCollection(200, at(2));
                const disputed = world
                    .debtOn(expense.id, { debtorUserId: THIRD_USER_ID, amountInCents: 600 })
                    .dispute("x", at(2));
                const settled = world
                    .debtOn(expense.id, { debtorUserId: FOURTH_USER_ID, amountInCents: 100 })
                    .applyCollection(100, at(2));
                const store = repos.householdDebtRepository;
                assert.deepEqual(await store.aggregates(DEMO_GROUP_ID), { openInCents: 0, disputedInCents: 0 });
                assert.equal(await store.existsForUser(DEMO_USER_ID), false);
                for (const debt of [open, disputed, settled]) await store.save(debt);
                assert.deepEqual(await store.aggregates(DEMO_GROUP_ID), { openInCents: 1_400, disputedInCents: 600 });
                assert.equal(await store.countOpenByGroup(DEMO_GROUP_ID), 2);
                assert.equal(await store.countOpenByCreditor(DEMO_GROUP_ID, DEMO_USER_ID), 2);
                assert.equal(await store.countOpenByCreditor(DEMO_GROUP_ID, OTHER_USER_ID), 0);
                assert.equal(await store.existsOpenInGroup(DEMO_GROUP_ID), true);
                assert.equal(await store.existsOpenForMember(DEMO_GROUP_ID, OTHER_USER_ID), true);
                assert.equal(await store.existsOpenForMember(DEMO_GROUP_ID, FOURTH_USER_ID), false);
                assert.equal(await store.existsForUser(FOURTH_USER_ID), true);
                assert.equal((await store.findOpenInvolving(DEMO_GROUP_ID, OTHER_USER_ID)).length, 1);
                assert.equal((await store.findOpenInvolving(DEMO_GROUP_ID, DEMO_USER_ID)).length, 2);
            }));

        void test("R8: los cobros se listan mas recientes primero, con conteo y clave de idempotencia por deuda y actor", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const debt = world.debtOn((await world.expense()).id);
                await repos.householdDebtRepository.save(debt);
                const collection = (minute: number, key?: string) =>
                    HouseholdDebtCollection.create({
                        id: randomUUID(),
                        debtId: debt.id,
                        groupId: debt.groupId,
                        amountInCents: 100,
                        remainingAfterInCents: 2_900 - minute,
                        collectedBy: DEMO_USER_ID,
                        idempotencyKey: key,
                        fingerprint: key === undefined ? null : "f",
                        now: at(minute),
                    });
                const first = collection(1, "clave-12345678");
                const second = collection(2);
                await repos.householdDebtCollectionRepository.save(first);
                await repos.householdDebtCollectionRepository.save(second);
                await assert.rejects(
                    repos.householdDebtCollectionRepository.save(collection(3, "clave-12345678")),
                    UniqueConstraintViolationError,
                );
                const page = await repos.householdDebtCollectionRepository.search({
                    debtId: debt.id,
                    page: 1,
                    limit: 1,
                });
                assert.deepEqual([page.total, page.items.map((item) => item.id)], [2, [second.id]]);
                assert.equal(await repos.householdDebtCollectionRepository.countByDebt(debt.id), 2);
                assert.equal(
                    (
                        await repos.householdDebtCollectionRepository.findByIdempotencyKey(
                            debt.id,
                            DEMO_USER_ID,
                            "clave-12345678",
                        )
                    )?.id,
                    first.id,
                );
                assert.equal(
                    await repos.householdDebtCollectionRepository.findByIdempotencyKey(
                        debt.id,
                        OTHER_USER_ID,
                        "clave-12345678",
                    ),
                    null,
                );
            }));

        void test("R20: findNotCancelledInvolving incluye ACTIVE, DISPUTED y SETTLED, excluye CANCELLED y respeta hogar y usuario", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const active = world.debtOn(expense.id, { amountInCents: 1_000, now: at(1) });
                const disputed = world
                    .debtOn(expense.id, { debtorUserId: THIRD_USER_ID, amountInCents: 600, now: at(2) })
                    .dispute("x", at(3));
                const settled = world
                    .debtOn(expense.id, { debtorUserId: FOURTH_USER_ID, amountInCents: 100, now: at(4) })
                    .applyCollection(100, at(5));
                const cancelled = world
                    .debtOn((await world.expense(OTHER_USER_ID)).id, {
                        creditorUserId: OTHER_USER_ID,
                        debtorUserId: DEMO_USER_ID,
                        createdBy: OTHER_USER_ID,
                        now: at(6),
                    })
                    .cancel(at(7));
                for (const debt of [cancelled, settled, disputed, active])
                    await repos.householdDebtRepository.save(debt);
                const store = repos.householdDebtRepository;

                assert.deepEqual(
                    (await store.findNotCancelledInvolving(DEMO_GROUP_ID, DEMO_USER_ID)).map((debt) => debt.id),
                    [active.id, disputed.id, settled.id],
                );
                assert.deepEqual(
                    (await store.findNotCancelledInvolving(DEMO_GROUP_ID, OTHER_USER_ID)).map((debt) => debt.id),
                    [active.id],
                );
                assert.deepEqual(
                    (await store.findNotCancelledInvolving(DEMO_GROUP_ID, FOURTH_USER_ID)).map((debt) => debt.status),
                    ["SETTLED"],
                );
                assert.deepEqual(await store.findNotCancelledInvolving(randomUUID(), DEMO_USER_ID), []);
                assert.deepEqual(await store.findNotCancelledInvolving(DEMO_GROUP_ID, randomUUID()), []);
                assert.deepEqual(await store.findNotCancelledInvolving("no-uuid", DEMO_USER_ID), []);
                assert.deepEqual(await store.findNotCancelledInvolving(DEMO_GROUP_ID, "no-uuid"), []);
            }));

        void test("R20: los cobros del hogar se listan por hogar en orden de creacion, de todas sus deudas", () =>
            withRepos(async (repos) => {
                const world = await seedDebtWorld(repos);
                const expense = await world.expense();
                const first = world.debtOn(expense.id, { amountInCents: 1_000 });
                const second = world.debtOn(expense.id, { debtorUserId: THIRD_USER_ID, amountInCents: 1_000 });
                await repos.householdDebtRepository.save(first);
                await repos.householdDebtRepository.save(second);
                const collect = (debtId: string, minute: number) =>
                    HouseholdDebtCollection.create({
                        id: randomUUID(),
                        debtId,
                        groupId: DEMO_GROUP_ID,
                        amountInCents: 100,
                        remainingAfterInCents: 900,
                        collectedBy: DEMO_USER_ID,
                        now: at(minute),
                    });
                const late = collect(first.id, 5);
                const early = collect(second.id, 2);
                const middle = collect(first.id, 3);
                for (const collection of [late, early, middle]) {
                    await repos.householdDebtCollectionRepository.save(collection);
                }
                const store = repos.householdDebtCollectionRepository;
                assert.deepEqual(
                    (await store.findByGroup(DEMO_GROUP_ID)).map((collection) => collection.id),
                    [early.id, middle.id, late.id],
                );
                assert.deepEqual(await store.findByGroup(randomUUID()), []);
                assert.deepEqual(await store.findByGroup("no-uuid"), []);
            }));
    });
}
