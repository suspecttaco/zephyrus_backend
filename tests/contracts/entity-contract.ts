import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Budget } from "../../src/domain/entities/budget.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { ShoppingList } from "../../src/domain/entities/shopping-list.js";
import { User } from "../../src/domain/entities/user.js";
import { GroupRole, SettlementStatus } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractRepositories } from "./repository-contract.js";
import { testFolio } from "../support/folio.js";

const NOT_A_UUID = "not-a-uuid";
const HOSTILE_TEXT = `O'Brien "quoted" ñ 日本 😀 \\ % _ '); DROP TABLE gastos;--`;
const CREATED_AT = new Date("2026-03-01T10:20:30.123Z");
const UPDATED_AT = new Date("2026-03-02T11:21:31.456Z");
const DELETED_AT = new Date("2026-06-07T08:09:10.111Z");

export type WithBackend = (body: (repos: ContractRepositories) => Promise<void>) => Promise<void>;

function newGroup(
    overrides: Partial<{
        name: string;
        description: string | null;
        createdBy: string;
        createdAt: Date;
        updatedAt: Date;
    }> = {},
): Group {
    return Group.restore({
        id: randomUUID(),
        name: overrides.name ?? "Hogar",
        description: overrides.description ?? null,
        createdBy: overrides.createdBy ?? DEMO_USER_ID,
        createdAt: overrides.createdAt ?? CREATED_AT,
        updatedAt: overrides.updatedAt ?? UPDATED_AT,
        deletedAt: null,
    });
}

function newCategory(name: string, createdAt = CREATED_AT): ExpenseCategory {
    return ExpenseCategory.restore({ id: randomUUID(), name, createdAt, updatedAt: UPDATED_AT });
}

function newExpense(
    overrides: Partial<{
        groupId: string;
        paidBy: string;
        categoryId: string;
        shoppingListId: string | null;
        date: Date;
        amountInCents: number;
        notes: string | null;
        description: string;
        createdAt: Date;
    }> = {},
): Expense {
    return Expense.restore({
        id: randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: overrides.paidBy ?? DEMO_USER_ID,
        categoryId: overrides.categoryId ?? FIXTURE_CATEGORY_ID,
        shoppingListId: overrides.shoppingListId ?? null,
        description: overrides.description ?? "Súper",
        notes: overrides.notes ?? null,
        amount: Money.fromCents(overrides.amountInCents ?? 1_500),
        date: overrides.date ?? new Date("2026-05-06T07:08:09.123Z"),
        createdAt: overrides.createdAt ?? CREATED_AT,
        updatedAt: UPDATED_AT,
        deletedAt: null,
    });
}

function newParticipation(
    expenseId: string,
    userId: string,
    amountInCents = 500,
    createdAt = CREATED_AT,
): ExpenseParticipation {
    return ExpenseParticipation.restore({
        id: randomUUID(),
        expenseId,
        userId,
        amount: Money.fromCents(amountInCents),
        createdAt,
        deletedAt: null,
    });
}

function newSettlement(
    overrides: Partial<{
        groupId: string;
        fromUserId: string;
        toUserId: string;
        status: SettlementStatus;
        amountInCents: number;
        createdAt: Date;
    }> = {},
): SettlementPayment {
    return SettlementPayment.restore({
        id: randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        fromUserId: overrides.fromUserId ?? OTHER_USER_ID,
        toUserId: overrides.toUserId ?? DEMO_USER_ID,
        amount: Money.fromCents(overrides.amountInCents ?? 700),
        status: overrides.status ?? SettlementStatus.CALCULATED_PENDING,
        notes: null,
        paidAt: null,
        verifiedAt: null,
        createdAt: overrides.createdAt ?? CREATED_AT,
        updatedAt: UPDATED_AT,
        deletedAt: null,
    });
}

function newBudget(
    overrides: Partial<{
        groupId: string;
        categoryId: string;
        limitAmountInCents: number;
        periodStart: Date;
        periodEnd: Date;
        createdAt: Date;
    }> = {},
): Budget {
    return Budget.restore({
        id: randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        categoryId: overrides.categoryId ?? FIXTURE_CATEGORY_ID,
        limitAmountInCents: overrides.limitAmountInCents ?? 50_000,
        periodStart: overrides.periodStart ?? new Date("2026-01-01T06:00:00.000Z"),
        periodEnd: overrides.periodEnd ?? new Date("2026-02-01T06:00:00.000Z"),
        createdBy: DEMO_USER_ID,
        createdAt: overrides.createdAt ?? CREATED_AT,
    });
}

function ids(items: readonly { id: string }[]): string[] {
    return items.map((item) => item.id);
}

function time(value: Date | null | undefined): number | undefined {
    return value?.getTime();
}

export function defineEntityContract(withBackend: WithBackend): void {
    void describe("groups", () => {
        void test("guarda y recupera todos los campos con texto hostil y descripción nula", () =>
            withBackend(async ({ groupRepository }) => {
                const described = newGroup({ name: HOSTILE_TEXT, description: HOSTILE_TEXT });
                const bare = newGroup();
                await groupRepository.save(described);
                await groupRepository.save(bare);
                const found = await groupRepository.findById(described.id);
                assert.ok(found);
                assert.deepEqual(
                    [found.name, found.description, found.createdBy],
                    [HOSTILE_TEXT, HOSTILE_TEXT, DEMO_USER_ID],
                );
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
                assert.equal(found.updatedAt.toISOString(), UPDATED_AT.toISOString());
                assert.equal(found.deletedAt, null);
                assert.equal((await groupRepository.findById(bare.id))?.description, null);
            }));

        void test("save es upsert: avanza updatedAt, conserva createdAt y la posición", () =>
            withBackend(async ({ groupRepository }) => {
                const first = newGroup({ name: "Primero" });
                const second = newGroup({ name: "Segundo" });
                await groupRepository.save(first);
                await groupRepository.save(second);
                const stored = await groupRepository.findById(first.id);
                assert.ok(stored);
                stored.update({ name: "Renombrado", description: "Nueva" });
                await groupRepository.save(stored);
                const reloaded = await groupRepository.findById(first.id);
                assert.ok(reloaded);
                assert.deepEqual([reloaded.name, reloaded.description], ["Renombrado", "Nueva"]);
                assert.ok(reloaded.updatedAt.getTime() > UPDATED_AT.getTime());
                assert.equal(time(reloaded.updatedAt), time(stored.updatedAt));
                assert.equal(reloaded.createdAt.toISOString(), CREATED_AT.toISOString());
                const listed = await groupRepository.list({ page: 1, limit: 50, createdBy: DEMO_USER_ID });
                assert.deepEqual(ids(listed.items).slice(-2), [first.id, second.id]);
            }));

        void test("findById desconocido o con id no UUID devuelve null", () =>
            withBackend(async ({ groupRepository }) => {
                assert.equal(await groupRepository.findById(randomUUID()), null);
                assert.equal(await groupRepository.findById(NOT_A_UUID), null);
            }));

        void test("mutar el grupo devuelto sin guardar no altera lo almacenado", () =>
            withBackend(async ({ groupRepository }) => {
                const copy = await groupRepository.findById(DEMO_GROUP_ID);
                assert.ok(copy);
                copy.rename("Cambiado en memoria");
                assert.equal((await groupRepository.findById(DEMO_GROUP_ID))?.name, "Casa demo");
            }));

        void test("list pagina con total, última página parcial y página fuera de rango vacía", () =>
            withBackend(async ({ groupRepository }) => {
                const created = [newGroup(), newGroup(), newGroup(), newGroup()];
                for (const group of created) await groupRepository.save(group);
                const first = await groupRepository.list({ page: 1, limit: 2 });
                const second = await groupRepository.list({ page: 2, limit: 2 });
                const third = await groupRepository.list({ page: 3, limit: 2 });
                assert.deepEqual([first.items.length, first.total], [2, 5]);
                assert.deepEqual([second.items.length, second.total], [2, 5]);
                assert.deepEqual([third.items.length, third.total], [1, 5]);
                assert.deepEqual(ids([...first.items, ...second.items, ...third.items]), [
                    DEMO_GROUP_ID,
                    ...ids(created),
                ]);
                assert.deepEqual(await groupRepository.list({ page: 9, limit: 2 }), { items: [], total: 5 });
            }));

        void test("list filtra por creador y un creador no UUID devuelve una página vacía", () =>
            withBackend(async ({ groupRepository }) => {
                const other = newGroup({ createdBy: OTHER_USER_ID });
                await groupRepository.save(other);
                assert.deepEqual(
                    ids((await groupRepository.list({ page: 1, limit: 10, createdBy: OTHER_USER_ID })).items),
                    [other.id],
                );
                const byDemo = await groupRepository.list({ page: 1, limit: 10, createdBy: DEMO_USER_ID });
                assert.deepEqual([byDemo.total, ids(byDemo.items)], [1, [DEMO_GROUP_ID]]);
                assert.deepEqual(await groupRepository.list({ page: 1, limit: 10, createdBy: NOT_A_UUID }), {
                    items: [],
                    total: 0,
                });
            }));

        void test("findByUser devuelve los grupos donde el usuario es miembro en orden de inserción", () =>
            withBackend(async ({ groupRepository, groupMembershipRepository }) => {
                const mine = newGroup({ name: "Mío" });
                const foreign = newGroup({ name: "Ajeno", createdBy: OTHER_USER_ID });
                await groupRepository.save(mine);
                await groupRepository.save(foreign);
                await groupMembershipRepository.save(
                    new GroupMembership({ groupId: mine.id, userId: OTHER_USER_ID, role: GroupRole.READER }),
                );
                await groupMembershipRepository.save(
                    new GroupMembership({ groupId: foreign.id, userId: OTHER_USER_ID, role: GroupRole.GROUP_ADMIN }),
                );
                assert.deepEqual(ids(await groupRepository.findByUser(OTHER_USER_ID)), [
                    DEMO_GROUP_ID,
                    mine.id,
                    foreign.id,
                ]);
                assert.deepEqual(ids(await groupRepository.findByUser(DEMO_USER_ID)), [DEMO_GROUP_ID]);
                assert.deepEqual(await groupRepository.findByUser(NOT_A_UUID), []);
                assert.deepEqual(await groupRepository.findByUser(randomUUID()), []);
            }));
    });

    void describe("group memberships", () => {
        void test("guarda y recupera rol y fecha de ingreso al milisegundo", () =>
            withBackend(async ({ groupMembershipRepository, userRepository }) => {
                const userId = randomUUID();
                await userRepository.save(
                    User.create({ id: userId, email: "m@example.test", passwordHash: "x", name: "M" }),
                );
                await groupMembershipRepository.save(
                    GroupMembership.restore({
                        groupId: DEMO_GROUP_ID,
                        userId,
                        role: GroupRole.READER,
                        joinedAt: CREATED_AT,
                    }),
                );
                const found = await groupMembershipRepository.find(DEMO_GROUP_ID, userId);
                assert.ok(found);
                assert.equal(found.role, GroupRole.READER);
                assert.equal(found.joinedAt.toISOString(), CREATED_AT.toISOString());
            }));

        void test("guardar de nuevo el mismo par cambia el rol sin duplicar la fila", () =>
            withBackend(async ({ groupMembershipRepository }) => {
                await groupMembershipRepository.save(
                    new GroupMembership({ groupId: DEMO_GROUP_ID, userId: OTHER_USER_ID, role: GroupRole.READER }),
                );
                const members = await groupMembershipRepository.findByGroup(DEMO_GROUP_ID);
                assert.deepEqual(
                    members.map((member) => [member.userId, member.role]),
                    [
                        [DEMO_USER_ID, GroupRole.GROUP_ADMIN],
                        [OTHER_USER_ID, GroupRole.READER],
                    ],
                );
            }));

        void test("find, findByGroup y findByUser devuelven vacío para desconocidos o ids no UUID", () =>
            withBackend(async ({ groupMembershipRepository }) => {
                assert.equal(await groupMembershipRepository.find(DEMO_GROUP_ID, randomUUID()), null);
                assert.equal(await groupMembershipRepository.find(NOT_A_UUID, DEMO_USER_ID), null);
                assert.equal(await groupMembershipRepository.find(DEMO_GROUP_ID, NOT_A_UUID), null);
                assert.deepEqual(await groupMembershipRepository.findByGroup(NOT_A_UUID), []);
                assert.deepEqual(await groupMembershipRepository.findByUser(NOT_A_UUID), []);
                assert.deepEqual(await groupMembershipRepository.findByGroup(randomUUID()), []);
            }));

        void test("summarizeByGroups cuenta miembros y da el rol del usuario, omitiendo hogares sin miembros", () =>
            withBackend(async ({ groupRepository, groupMembershipRepository }) => {
                const shared = newGroup();
                const empty = newGroup({ name: "Vacío" });
                await groupRepository.save(shared);
                await groupRepository.save(empty);
                for (const [userId, role] of [
                    [DEMO_USER_ID, GroupRole.GROUP_ADMIN],
                    [OTHER_USER_ID, GroupRole.READER],
                ] as const) {
                    await groupMembershipRepository.save(new GroupMembership({ groupId: shared.id, userId, role }));
                }
                const summaries = await groupMembershipRepository.summarizeByGroups(
                    [shared.id, empty.id, NOT_A_UUID],
                    OTHER_USER_ID,
                );
                assert.deepEqual([...summaries], [[shared.id, { memberCount: 2, myRole: GroupRole.READER }]]);
                const stranger = await groupMembershipRepository.summarizeByGroups([shared.id], randomUUID());
                assert.deepEqual(stranger.get(shared.id), { memberCount: 2, myRole: null });
                assert.equal((await groupMembershipRepository.summarizeByGroups([], DEMO_USER_ID)).size, 0);
            }));

        void test("findByUser lista las pertenencias del usuario y los grupos quedan aislados entre sí", () =>
            withBackend(async ({ groupRepository, groupMembershipRepository }) => {
                const other = newGroup({ createdBy: OTHER_USER_ID });
                await groupRepository.save(other);
                await groupMembershipRepository.save(
                    new GroupMembership({ groupId: other.id, userId: OTHER_USER_ID, role: GroupRole.GROUP_ADMIN }),
                );
                assert.deepEqual(
                    (await groupMembershipRepository.findByUser(OTHER_USER_ID)).map((member) => member.groupId),
                    [DEMO_GROUP_ID, other.id],
                );
                assert.deepEqual(
                    (await groupMembershipRepository.findByGroup(other.id)).map((member) => member.userId),
                    [OTHER_USER_ID],
                );
            }));

        void test("remove elimina solo esa pertenencia y es idempotente", () =>
            withBackend(async ({ groupMembershipRepository }) => {
                await groupMembershipRepository.remove(DEMO_GROUP_ID, OTHER_USER_ID);
                await groupMembershipRepository.remove(DEMO_GROUP_ID, OTHER_USER_ID);
                await groupMembershipRepository.remove(NOT_A_UUID, OTHER_USER_ID);
                await groupMembershipRepository.remove(DEMO_GROUP_ID, NOT_A_UUID);
                assert.equal(await groupMembershipRepository.find(DEMO_GROUP_ID, OTHER_USER_ID), null);
                assert.ok(await groupMembershipRepository.find(DEMO_GROUP_ID, DEMO_USER_ID));
            }));
    });

    void describe("expense categories", () => {
        void test("guarda y recupera nombre y fechas con texto hostil", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                const category = newCategory(HOSTILE_TEXT);
                await expenseCategoryRepository.save(category);
                const found = await expenseCategoryRepository.findById(category.id);
                assert.ok(found);
                assert.equal(found.name, HOSTILE_TEXT);
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
                assert.equal(found.updatedAt.toISOString(), UPDATED_AT.toISOString());
            }));

        void test("findByName ignora mayúsculas y devuelve null si no existe", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                assert.equal(
                    (await expenseCategoryRepository.findByName("CATEGORIA DE PRUEBA"))?.id,
                    FIXTURE_CATEGORY_ID,
                );
                assert.equal(
                    (await expenseCategoryRepository.findByName("categoria de prueba"))?.id,
                    FIXTURE_CATEGORY_ID,
                );
                assert.equal(await expenseCategoryRepository.findByName("No existe"), null);
            }));

        void test("un nombre repetido con otra capitalización lanza UniqueConstraintViolationError", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                const duplicate = newCategory("CATEGORIA DE PRUEBA");
                await assert.rejects(expenseCategoryRepository.save(duplicate), UniqueConstraintViolationError);
                assert.equal(await expenseCategoryRepository.findById(duplicate.id), null);
            }));

        void test("renombrar con upsert conserva la posición y permite cambiar solo la capitalización", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                const extra = newCategory("Extra");
                await expenseCategoryRepository.save(extra);
                const stored = await expenseCategoryRepository.findById(FIXTURE_CATEGORY_ID);
                assert.ok(stored);
                stored.rename("CATEGORIA DE PRUEBA");
                await expenseCategoryRepository.save(stored);
                const listed = await expenseCategoryRepository.list({ page: 1, limit: 10 });
                assert.deepEqual(ids(listed.items), [FIXTURE_CATEGORY_ID, extra.id]);
                assert.equal(listed.items[0].name, "CATEGORIA DE PRUEBA");
                assert.ok(listed.items[0].updatedAt.getTime() > UPDATED_AT.getTime());
            }));

        void test("list pagina con total y página fuera de rango vacía", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                for (const name of ["Uno", "Dos", "Tres"]) await expenseCategoryRepository.save(newCategory(name));
                const first = await expenseCategoryRepository.list({ page: 1, limit: 3 });
                const second = await expenseCategoryRepository.list({ page: 2, limit: 3 });
                assert.deepEqual([first.items.length, first.total, second.items.length], [3, 4, 1]);
                assert.deepEqual(await expenseCategoryRepository.list({ page: 5, limit: 3 }), { items: [], total: 4 });
            }));

        void test("list con q ignora mayúsculas y acentos en ambos sentidos, distingue la ñ y cuenta el total filtrado", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                const stored = [
                    "Alimentación",
                    "Alimentos del mes",
                    "Cañería",
                    "Jose",
                    "Transporte",
                    "Música".normalize("NFD"),
                ];
                for (const name of stored) await expenseCategoryRepository.save(newCategory(name));
                const search = (q: string, page = 1, limit = 10) =>
                    expenseCategoryRepository.list({ page, limit, q, sortBy: "name" });
                const names = async (q: string) => (await search(q)).items.map((item) => item.name);
                for (const q of ["alimentacion", "ALIMENTACIÓN", "alimentación".normalize("NFD"), "ción"]) {
                    assert.deepEqual(await names(q), ["Alimentación"], q);
                }
                assert.deepEqual(await names("jósé"), ["Jose"]);
                assert.deepEqual(await names("musica"), ["Música".normalize("NFD")]);
                assert.deepEqual(await names("MÚSICA"), ["Música".normalize("NFD")]);
                assert.deepEqual(await names("cañeria"), ["Cañería"]);
                assert.deepEqual(await names("cañeria".normalize("NFD")), ["Cañería"]);
                assert.deepEqual(await names("caneria"), []);
                const paged = await search("alímen", 2, 1);
                assert.deepEqual([paged.items.map((item) => item.name), paged.total], [["Alimentos del mes"], 2]);
                assert.deepEqual(await search("\u0301\u0308"), { items: [], total: 0 });
                assert.deepEqual(await search("no existe"), { items: [], total: 0 });
            }));

        void test("los comodines % _ y \\ de q se tratan como texto literal", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                for (const name of ["100% real", "a_b", "axb", "ruta\\sub"]) {
                    await expenseCategoryRepository.save(newCategory(name));
                }
                const names = async (q: string) =>
                    (await expenseCategoryRepository.list({ page: 1, limit: 10, q, sortBy: "name" })).items.map(
                        (item) => item.name,
                    );
                assert.deepEqual(await names("%"), ["100% real"]);
                assert.deepEqual(await names("_"), ["a_b"]);
                assert.deepEqual(await names("\\"), ["ruta\\sub"]);
                assert.deepEqual(await names("a_b"), ["a_b"]);
            }));

        void test("findById desconocido o no UUID devuelve null y delete es idempotente", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                assert.equal(await expenseCategoryRepository.findById(randomUUID()), null);
                assert.equal(await expenseCategoryRepository.findById(NOT_A_UUID), null);
                const category = newCategory("Temporal");
                await expenseCategoryRepository.save(category);
                await expenseCategoryRepository.delete(category.id);
                await expenseCategoryRepository.delete(category.id);
                await expenseCategoryRepository.delete(NOT_A_UUID);
                assert.equal(await expenseCategoryRepository.findById(category.id), null);
            }));
    });

    void describe("expenses", () => {
        void test("R20: listInvolving y findForUserLines acotan los gastos y participaciones al usuario, sin borrados ni otros hogares", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository, groupRepository }) => {
                const otherGroup = newGroup();
                await groupRepository.save(otherGroup);
                const day = (n: number): Date => new Date(Date.UTC(2026, 2, n));
                const paidByDemoSplit = newExpense({ paidBy: DEMO_USER_ID, date: day(1) });
                const paidByOther = newExpense({ paidBy: OTHER_USER_ID, date: day(2) });
                const demoParticipates = newExpense({ paidBy: OTHER_USER_ID, date: day(3) });
                const demoAlone = newExpense({ paidBy: DEMO_USER_ID, date: day(4) });
                const foreign = newExpense({ paidBy: DEMO_USER_ID, groupId: otherGroup.id, date: day(5) });
                const removed = newExpense({ paidBy: DEMO_USER_ID, date: day(6) });
                for (const expense of [paidByDemoSplit, paidByOther, demoParticipates, demoAlone, foreign, removed]) {
                    await expenseRepository.save(expense);
                }
                const share = (expense: Expense, userId: string) => {
                    const participation = newParticipation(expense.id, userId);
                    return expenseParticipationRepository.save(participation).then(() => participation);
                };
                const splitDemo = await share(paidByDemoSplit, DEMO_USER_ID);
                const splitOther = await share(paidByDemoSplit, OTHER_USER_ID);
                const otherOwn = await share(paidByOther, OTHER_USER_ID);
                const revoked = await share(paidByOther, DEMO_USER_ID);
                await expenseParticipationRepository.softDelete(revoked.id, day(10));
                const joinedDemo = await share(demoParticipates, DEMO_USER_ID);
                const joinedOther = await share(demoParticipates, OTHER_USER_ID);
                await share(foreign, DEMO_USER_ID);
                await share(removed, OTHER_USER_ID);
                await expenseRepository.softDelete(removed.id, day(10));

                const idsOf = (items: readonly { id: string }[]): string[] => items.map((item) => item.id);
                assert.deepEqual(idsOf(await expenseRepository.listInvolving(DEMO_GROUP_ID, DEMO_USER_ID)), [
                    demoAlone.id,
                    demoParticipates.id,
                    paidByDemoSplit.id,
                ]);
                assert.deepEqual(idsOf(await expenseRepository.listInvolving(DEMO_GROUP_ID, OTHER_USER_ID)), [
                    demoParticipates.id,
                    paidByOther.id,
                    paidByDemoSplit.id,
                ]);
                assert.deepEqual(idsOf(await expenseRepository.listInvolving(otherGroup.id, DEMO_USER_ID)), [
                    foreign.id,
                ]);
                assert.deepEqual(await expenseRepository.listInvolving(randomUUID(), DEMO_USER_ID), []);
                assert.deepEqual(await expenseRepository.listInvolving(DEMO_GROUP_ID, randomUUID()), []);
                assert.deepEqual(await expenseRepository.listInvolving("no-uuid", DEMO_USER_ID), []);

                const sorted = (ids: readonly string[]): string[] => [...ids].sort();
                assert.deepEqual(
                    sorted(idsOf(await expenseParticipationRepository.findForUserLines(DEMO_GROUP_ID, DEMO_USER_ID))),
                    sorted([splitDemo.id, splitOther.id, joinedDemo.id]),
                );
                assert.deepEqual(
                    sorted(idsOf(await expenseParticipationRepository.findForUserLines(DEMO_GROUP_ID, OTHER_USER_ID))),
                    sorted([splitOther.id, otherOwn.id, joinedDemo.id, joinedOther.id]),
                );
                assert.deepEqual(
                    await expenseParticipationRepository.findForUserLines(DEMO_GROUP_ID, randomUUID()),
                    [],
                );
                assert.deepEqual(await expenseParticipationRepository.findForUserLines("no-uuid", DEMO_USER_ID), []);
            }));

        void test("guarda y recupera todos los campos con notas, monto y fechas al milisegundo", () =>
            withBackend(async ({ expenseRepository }) => {
                const expense = newExpense({
                    description: HOSTILE_TEXT,
                    notes: HOSTILE_TEXT,
                    amountInCents: 987_654_321,
                });
                const bare = newExpense();
                await expenseRepository.save(expense);
                await expenseRepository.save(bare);
                const found = await expenseRepository.findById(expense.id);
                assert.ok(found);
                assert.deepEqual(
                    [found.groupId, found.paidBy, found.categoryId, found.description, found.notes],
                    [DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, HOSTILE_TEXT, HOSTILE_TEXT],
                );
                assert.equal(found.amount.amountInCents, 987_654_321);
                assert.equal(found.date.toISOString(), "2026-05-06T07:08:09.123Z");
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
                assert.equal(found.updatedAt.toISOString(), UPDATED_AT.toISOString());
                assert.equal(found.deletedAt, null);
                assert.equal((await expenseRepository.findById(bare.id))?.notes, null);
            }));

        void test("R19: el vínculo con una lista de compras se guarda, se lee por id, por hogar y por búsqueda, y se quita con null", () =>
            withBackend(async ({ expenseRepository, shoppingListRepository }) => {
                const list = ShoppingList.create({
                    id: randomUUID(),
                    groupId: DEMO_GROUP_ID,
                    name: "Despensa",
                    createdBy: DEMO_USER_ID,
                });
                await shoppingListRepository.save(list);
                const linked = newExpense({ shoppingListId: list.id });
                const bare = newExpense();
                await expenseRepository.save(linked);
                await expenseRepository.save(bare);

                assert.equal((await expenseRepository.findById(linked.id))?.shoppingListId, list.id);
                assert.equal((await expenseRepository.findById(bare.id))?.shoppingListId, null);
                const byGroup = new Map(
                    (await expenseRepository.listByGroup(DEMO_GROUP_ID)).map((item) => [item.id, item.shoppingListId]),
                );
                assert.deepEqual([byGroup.get(linked.id), byGroup.get(bare.id)], [list.id, null]);
                const searched = (await expenseRepository.search({ page: 1, limit: 10, groupId: DEMO_GROUP_ID })).items;
                assert.deepEqual(searched.map((item) => item.shoppingListId).sort(), [list.id, null].sort());

                await expenseRepository.save(linked.with({ shoppingListId: null }));
                assert.equal((await expenseRepository.findById(linked.id))?.shoppingListId, null);
                await expenseRepository.save(bare.with({ shoppingListId: list.id }));
                assert.equal((await expenseRepository.findById(bare.id))?.shoppingListId, list.id);
            }));

        void test("save es upsert: avanza updatedAt, conserva createdAt y no duplica", () =>
            withBackend(async ({ expenseRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const changed = expense.with({ amountInCents: 2_500, notes: "con nota" });
                await expenseRepository.save(changed);
                const found = await expenseRepository.findById(expense.id);
                assert.ok(found);
                assert.deepEqual([found.amount.amountInCents, found.notes], [2_500, "con nota"]);
                assert.equal(time(found.updatedAt), time(changed.updatedAt));
                assert.ok(found.updatedAt.getTime() > UPDATED_AT.getTime());
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
                assert.equal((await expenseRepository.search({ page: 1, limit: 10 })).total, 1);
            }));

        void test("findById desconocido o no UUID devuelve null", () =>
            withBackend(async ({ expenseRepository }) => {
                assert.equal(await expenseRepository.findById(randomUUID()), null);
                assert.equal(await expenseRepository.findById(NOT_A_UUID), null);
            }));

        void test("search ordena por fecha descendente con desempate por inserción descendente", () =>
            withBackend(async ({ expenseRepository }) => {
                const tie = new Date("2026-04-10T00:00:00.000Z");
                const oldest = newExpense({ date: new Date("2026-01-01T00:00:00.000Z") });
                const tieFirst = newExpense({ date: tie });
                const tieSecond = newExpense({ date: tie });
                const newest = newExpense({ date: new Date("2026-09-01T00:00:00.000Z") });
                for (const expense of [oldest, tieFirst, tieSecond, newest]) await expenseRepository.save(expense);
                await expenseRepository.save(tieFirst.with({ notes: "tocado" }));
                const page = await expenseRepository.search({ page: 1, limit: 10 });
                assert.deepEqual(ids(page.items), [newest.id, tieSecond.id, tieFirst.id, oldest.id]);
            }));

        void test("search pagina con total, última página parcial y fuera de rango vacía", () =>
            withBackend(async ({ expenseRepository }) => {
                for (let day = 1; day <= 5; day += 1) {
                    await expenseRepository.save(newExpense({ date: new Date(Date.UTC(2026, 0, day)) }));
                }
                const sizes = [];
                for (const page of [1, 2, 3]) {
                    const result = await expenseRepository.search({ page, limit: 2 });
                    sizes.push([result.items.length, result.total]);
                }
                assert.deepEqual(sizes, [
                    [2, 5],
                    [2, 5],
                    [1, 5],
                ]);
                assert.deepEqual(await expenseRepository.search({ page: 9, limit: 2 }), { items: [], total: 5 });
            }));

        void test("search filtra por grupo, categoría y pagador y combina filtros", () =>
            withBackend(async ({ expenseRepository, groupRepository, expenseCategoryRepository }) => {
                const otherGroup = newGroup();
                const otherCategory = newCategory("Otra");
                await groupRepository.save(otherGroup);
                await expenseCategoryRepository.save(otherCategory);
                const base = newExpense();
                const inOtherGroup = newExpense({ groupId: otherGroup.id });
                const otherCat = newExpense({ categoryId: otherCategory.id });
                const paidByOther = newExpense({ paidBy: OTHER_USER_ID });
                for (const expense of [base, inOtherGroup, otherCat, paidByOther])
                    await expenseRepository.save(expense);
                const search = async (filter: object) =>
                    new Set(ids((await expenseRepository.search({ page: 1, limit: 10, ...filter })).items));
                assert.deepEqual(await search({ groupId: otherGroup.id }), new Set([inOtherGroup.id]));
                assert.deepEqual(await search({ categoryId: otherCategory.id }), new Set([otherCat.id]));
                assert.deepEqual(await search({ paidBy: OTHER_USER_ID }), new Set([paidByOther.id]));
                assert.deepEqual(
                    await search({ groupId: DEMO_GROUP_ID, categoryId: FIXTURE_CATEGORY_ID, paidBy: DEMO_USER_ID }),
                    new Set([base.id]),
                );
                assert.deepEqual(
                    await search({ groupId: DEMO_GROUP_ID }),
                    new Set([base.id, otherCat.id, paidByOther.id]),
                );
                for (const key of ["groupId", "categoryId", "paidBy"]) {
                    assert.deepEqual(await expenseRepository.search({ page: 1, limit: 10, [key]: NOT_A_UUID }), {
                        items: [],
                        total: 0,
                    });
                }
            }));

        void test("search y listByGroup usan el rango [from, to) con from inclusivo y to exclusivo", () =>
            withBackend(async ({ expenseRepository }) => {
                const from = new Date("2026-05-01T00:00:00.000Z");
                const to = new Date("2026-06-01T00:00:00.000Z");
                const before = newExpense({ date: new Date("2026-04-30T23:59:59.999Z") });
                const atFrom = newExpense({ date: from });
                const inside = newExpense({ date: new Date("2026-05-31T23:59:59.999Z") });
                const atTo = newExpense({ date: to });
                for (const expense of [before, atFrom, inside, atTo]) await expenseRepository.save(expense);
                const searched = await expenseRepository.search({
                    page: 1,
                    limit: 10,
                    groupId: DEMO_GROUP_ID,
                    from,
                    to,
                });
                assert.deepEqual(ids(searched.items), [inside.id, atFrom.id]);
                assert.equal(searched.total, 2);
                assert.deepEqual(ids(await expenseRepository.listByGroup(DEMO_GROUP_ID, { from, to })), [
                    inside.id,
                    atFrom.id,
                ]);
                assert.deepEqual(ids(await expenseRepository.listByGroup(DEMO_GROUP_ID, { from })), [
                    atTo.id,
                    inside.id,
                    atFrom.id,
                ]);
                assert.deepEqual(ids(await expenseRepository.listByGroup(DEMO_GROUP_ID, { to: from })), [before.id]);
            }));

        void test("listByGroup aísla por grupo y devuelve vacío para grupos desconocidos o no UUID", () =>
            withBackend(async ({ expenseRepository, groupRepository }) => {
                const otherGroup = newGroup();
                await groupRepository.save(otherGroup);
                const mine = newExpense();
                await expenseRepository.save(mine);
                await expenseRepository.save(newExpense({ groupId: otherGroup.id }));
                assert.deepEqual(ids(await expenseRepository.listByGroup(DEMO_GROUP_ID)), [mine.id]);
                assert.deepEqual(await expenseRepository.listByGroup(randomUUID()), []);
                assert.deepEqual(await expenseRepository.listByGroup(NOT_A_UUID), []);
            }));
    });

    void describe("expense participations", () => {
        void test("guarda y recupera todos los campos incluido el monto cero", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const share = newParticipation(expense.id, OTHER_USER_ID, 0);
                await expenseParticipationRepository.save(share);
                const found = await expenseParticipationRepository.findById(share.id);
                assert.ok(found);
                assert.deepEqual(
                    [found.expenseId, found.userId, found.amount.amountInCents],
                    [expense.id, OTHER_USER_ID, 0],
                );
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
                assert.equal(found.deletedAt, null);
            }));

        void test("save es upsert y no duplica la participación", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const share = newParticipation(expense.id, OTHER_USER_ID, 100);
                await expenseParticipationRepository.save(share);
                await expenseParticipationRepository.save(
                    ExpenseParticipation.restore({ ...share.toProps(), amount: Money.fromCents(900) }),
                );
                const all = await expenseParticipationRepository.findByExpense(expense.id);
                assert.deepEqual(
                    all.map((item) => [item.id, item.amount.amountInCents]),
                    [[share.id, 900]],
                );
            }));

        void test("findByExpense y findByExpenseIds devuelven en orden de inserción y descartan ids inválidos", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const first = newExpense();
                const second = newExpense();
                await expenseRepository.save(first);
                await expenseRepository.save(second);
                const a = newParticipation(first.id, DEMO_USER_ID);
                const b = newParticipation(second.id, DEMO_USER_ID);
                const c = newParticipation(first.id, OTHER_USER_ID);
                for (const share of [a, b, c]) await expenseParticipationRepository.save(share);
                assert.deepEqual(ids(await expenseParticipationRepository.findByExpense(first.id)), [a.id, c.id]);
                assert.deepEqual(ids(await expenseParticipationRepository.findByExpenseIds([second.id, first.id])), [
                    a.id,
                    b.id,
                    c.id,
                ]);
                assert.deepEqual(ids(await expenseParticipationRepository.findByExpenseIds([first.id, NOT_A_UUID])), [
                    a.id,
                    c.id,
                ]);
                assert.deepEqual(await expenseParticipationRepository.findByExpenseIds([]), []);
                assert.deepEqual(await expenseParticipationRepository.findByExpenseIds([NOT_A_UUID]), []);
                assert.deepEqual(await expenseParticipationRepository.findByExpense(NOT_A_UUID), []);
                assert.equal(await expenseParticipationRepository.findById(NOT_A_UUID), null);
                assert.equal(await expenseParticipationRepository.findById(randomUUID()), null);
            }));

        void test("findByExpenseIds resuelve miles de gastos en una sola llamada", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const share = newParticipation(expense.id, DEMO_USER_ID);
                await expenseParticipationRepository.save(share);
                const many = [...Array.from({ length: 2_500 }, () => randomUUID()), expense.id];
                assert.deepEqual(ids(await expenseParticipationRepository.findByExpenseIds(many)), [share.id]);
            }));

        void test("list filtra por gasto, usuario y grupo, y pagina", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository, groupRepository }) => {
                const otherGroup = newGroup();
                await groupRepository.save(otherGroup);
                const inDemo = newExpense();
                const inOther = newExpense({ groupId: otherGroup.id });
                await expenseRepository.save(inDemo);
                await expenseRepository.save(inOther);
                const a = newParticipation(inDemo.id, DEMO_USER_ID);
                const b = newParticipation(inDemo.id, OTHER_USER_ID);
                const c = newParticipation(inOther.id, OTHER_USER_ID);
                for (const share of [a, b, c]) await expenseParticipationRepository.save(share);
                const list = async (filter: object, page = 1, limit = 10) =>
                    expenseParticipationRepository.list({ page, limit, ...filter });
                assert.deepEqual(ids((await list({})).items), [a.id, b.id, c.id]);
                assert.deepEqual(ids((await list({ expenseId: inDemo.id })).items), [a.id, b.id]);
                assert.deepEqual(ids((await list({ userId: OTHER_USER_ID })).items), [b.id, c.id]);
                assert.deepEqual(ids((await list({ groupId: otherGroup.id })).items), [c.id]);
                assert.deepEqual(ids((await list({ groupId: DEMO_GROUP_ID, userId: OTHER_USER_ID })).items), [b.id]);
                const paged = await list({}, 2, 2);
                assert.deepEqual([ids(paged.items), paged.total], [[c.id], 3]);
                assert.deepEqual(await list({}, 7, 2), { items: [], total: 3 });
                for (const key of ["expenseId", "userId", "groupId"]) {
                    assert.deepEqual(await list({ [key]: NOT_A_UUID }), { items: [], total: 0 });
                }
            }));

        void test("un participante repetido en el mismo gasto lanza UniqueConstraintViolationError", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                await expenseParticipationRepository.save(newParticipation(expense.id, OTHER_USER_ID));
                const duplicate = newParticipation(expense.id, OTHER_USER_ID, 1);
                await assert.rejects(expenseParticipationRepository.save(duplicate), UniqueConstraintViolationError);
                assert.equal(await expenseParticipationRepository.findById(duplicate.id), null);
                await expenseParticipationRepository.save(newParticipation(expense.id, DEMO_USER_ID));
            }));
    });

    void describe("settlements", () => {
        void test("R20: findVerifiedByGroup trae solo las VERIFIED_SETTLED sin borrar del hogar, en orden de creacion", () =>
            withBackend(async ({ settlementRepository, groupRepository }) => {
                const otherGroup = newGroup();
                await groupRepository.save(otherGroup);
                const verified = (createdAt: Date, groupId?: string) =>
                    newSettlement({ status: SettlementStatus.VERIFIED_SETTLED, createdAt, groupId });
                const late = verified(new Date("2026-03-03T00:00:00.000Z"));
                const early = verified(new Date("2026-03-01T00:00:00.000Z"));
                const deleted = verified(new Date("2026-03-02T00:00:00.000Z"));
                const foreign = verified(new Date("2026-03-01T00:00:00.000Z"), otherGroup.id);
                const pending = newSettlement({ status: SettlementStatus.PAID_UNDER_REVIEW });
                const cancelled = newSettlement({ status: SettlementStatus.CANCELLED });
                for (const item of [late, early, deleted, foreign, pending, cancelled]) {
                    await settlementRepository.save(item);
                }
                assert.equal(await settlementRepository.softDelete(deleted.id, DELETED_AT), true);

                assert.deepEqual(
                    (await settlementRepository.findVerifiedByGroup(DEMO_GROUP_ID)).map((item) => item.id),
                    [early.id, late.id],
                );
                assert.deepEqual(
                    (await settlementRepository.findVerifiedByGroup(otherGroup.id)).map((item) => item.id),
                    [foreign.id],
                );
                assert.deepEqual(await settlementRepository.findVerifiedByGroup(randomUUID()), []);
                assert.deepEqual(await settlementRepository.findVerifiedByGroup(NOT_A_UUID), []);
            }));

        void test("guarda y recupera todos los campos con fechas de pago y verificación", () =>
            withBackend(async ({ settlementRepository }) => {
                const paidAt = new Date("2026-07-08T09:10:11.222Z");
                const verifiedAt = new Date("2026-07-09T09:10:11.333Z");
                const settlement = SettlementPayment.restore({
                    ...newSettlement({ status: SettlementStatus.VERIFIED_SETTLED, amountInCents: 12_345 }).toProps(),
                    notes: HOSTILE_TEXT,
                    paidAt,
                    verifiedAt,
                });
                const bare = newSettlement();
                await settlementRepository.save(settlement);
                await settlementRepository.save(bare);
                const found = await settlementRepository.findById(settlement.id);
                assert.ok(found);
                assert.deepEqual(
                    [found.groupId, found.fromUserId, found.toUserId, found.status, found.notes],
                    [DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, SettlementStatus.VERIFIED_SETTLED, HOSTILE_TEXT],
                );
                assert.equal(found.amount.amountInCents, 12_345);
                assert.equal(found.paidAt?.toISOString(), paidAt.toISOString());
                assert.equal(found.verifiedAt?.toISOString(), verifiedAt.toISOString());
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
                assert.equal(found.updatedAt.toISOString(), UPDATED_AT.toISOString());
                const pending = await settlementRepository.findById(bare.id);
                assert.deepEqual(
                    [pending?.notes, pending?.paidAt, pending?.verifiedAt, pending?.status],
                    [null, null, null, SettlementStatus.CALCULATED_PENDING],
                );
            }));

        void test("save es upsert: avanza updatedAt y conserva la posición", () =>
            withBackend(async ({ settlementRepository }) => {
                const first = newSettlement();
                const second = newSettlement();
                await settlementRepository.save(first);
                await settlementRepository.save(second);
                const changed = first.with({ status: SettlementStatus.NOTIFIED, notes: "avisado" });
                await settlementRepository.save(changed);
                const page = await settlementRepository.search({ page: 1, limit: 10 });
                assert.deepEqual(ids(page.items), [first.id, second.id]);
                assert.deepEqual([page.items[0].status, page.items[0].notes], [SettlementStatus.NOTIFIED, "avisado"]);
                assert.equal(time(page.items[0].updatedAt), time(changed.updatedAt));
                assert.ok(page.items[0].updatedAt.getTime() > UPDATED_AT.getTime());
            }));

        void test("findById desconocido o no UUID devuelve null", () =>
            withBackend(async ({ settlementRepository }) => {
                assert.equal(await settlementRepository.findById(randomUUID()), null);
                assert.equal(await settlementRepository.findById(NOT_A_UUID), null);
            }));

        void test("search filtra por grupo, deudor, acreedor y estado y combina filtros", () =>
            withBackend(async ({ settlementRepository, groupRepository }) => {
                const otherGroup = newGroup();
                await groupRepository.save(otherGroup);
                const base = newSettlement();
                const reverse = newSettlement({ fromUserId: DEMO_USER_ID, toUserId: OTHER_USER_ID });
                const notified = newSettlement({ status: SettlementStatus.NOTIFIED });
                const elsewhere = newSettlement({ groupId: otherGroup.id });
                for (const item of [base, reverse, notified, elsewhere]) await settlementRepository.save(item);
                const search = async (filter: object) =>
                    ids((await settlementRepository.search({ page: 1, limit: 10, ...filter })).items);
                assert.deepEqual(await search({ groupId: otherGroup.id }), [elsewhere.id]);
                assert.deepEqual(await search({ fromUserId: DEMO_USER_ID }), [reverse.id]);
                assert.deepEqual(await search({ toUserId: DEMO_USER_ID }), [base.id, notified.id, elsewhere.id]);
                assert.deepEqual(await search({ status: SettlementStatus.NOTIFIED }), [notified.id]);
                assert.deepEqual(
                    await search({ groupId: DEMO_GROUP_ID, fromUserId: OTHER_USER_ID, toUserId: DEMO_USER_ID }),
                    [base.id, notified.id],
                );
                assert.deepEqual(
                    await search({ fromUserId: OTHER_USER_ID, status: SettlementStatus.CALCULATED_PENDING }),
                    [base.id, elsewhere.id],
                );
                for (const key of ["groupId", "fromUserId", "toUserId"]) {
                    assert.deepEqual(await settlementRepository.search({ page: 1, limit: 10, [key]: NOT_A_UUID }), {
                        items: [],
                        total: 0,
                    });
                }
            }));

        void test("search pagina con total, última página parcial y fuera de rango vacía", () =>
            withBackend(async ({ settlementRepository }) => {
                const created = [newSettlement(), newSettlement(), newSettlement(), newSettlement(), newSettlement()];
                for (const item of created) await settlementRepository.save(item);
                const pages = [];
                for (const page of [1, 2, 3]) pages.push(await settlementRepository.search({ page, limit: 2 }));
                assert.deepEqual(
                    pages.map((result) => [result.items.length, result.total]),
                    [
                        [2, 5],
                        [2, 5],
                        [1, 5],
                    ],
                );
                assert.deepEqual(ids(pages.flatMap((result) => result.items)), ids(created));
                assert.deepEqual(await settlementRepository.search({ page: 8, limit: 2 }), { items: [], total: 5 });
            }));
    });

    void describe("budgets", () => {
        const jan = (day: number) => new Date(Date.UTC(2026, 0, day, 6));
        const feb = (day: number) => new Date(Date.UTC(2026, 1, day, 6));

        void test("guarda y recupera todos los campos", () =>
            withBackend(async ({ budgetRepository }) => {
                const budget = newBudget({ limitAmountInCents: 12_345_678, periodStart: jan(1), periodEnd: feb(1) });
                await budgetRepository.save(budget);
                const found = await budgetRepository.findById(budget.id);
                assert.ok(found);
                assert.deepEqual(
                    [found.groupId, found.categoryId, found.createdBy, found.limitAmount.amountInCents],
                    [DEMO_GROUP_ID, FIXTURE_CATEGORY_ID, DEMO_USER_ID, 12_345_678],
                );
                assert.equal(found.periodStart.toISOString(), jan(1).toISOString());
                assert.equal(found.periodEnd.toISOString(), feb(1).toISOString());
                assert.equal(found.createdAt.toISOString(), CREATED_AT.toISOString());
            }));

        void test("findById desconocido o no UUID devuelve null", () =>
            withBackend(async ({ budgetRepository }) => {
                assert.equal(await budgetRepository.findById(randomUUID()), null);
                assert.equal(await budgetRepository.findById(NOT_A_UUID), null);
            }));

        void test("findOverlapping usa periodos semiabiertos y respeta hogar y categoría", () =>
            withBackend(async ({ budgetRepository, groupRepository, expenseCategoryRepository }) => {
                const otherGroup = newGroup();
                const otherCategory = newCategory("Otra");
                await groupRepository.save(otherGroup);
                await expenseCategoryRepository.save(otherCategory);
                const existing = newBudget({ periodStart: jan(1), periodEnd: feb(1) });
                await budgetRepository.save(existing);
                await budgetRepository.save(
                    newBudget({ groupId: otherGroup.id, periodStart: jan(1), periodEnd: feb(1) }),
                );
                await budgetRepository.save(
                    newBudget({ categoryId: otherCategory.id, periodStart: jan(1), periodEnd: feb(1) }),
                );
                const overlapping = (from: Date, to: Date) =>
                    budgetRepository.findOverlapping(DEMO_GROUP_ID, FIXTURE_CATEGORY_ID, from, to);
                assert.deepEqual(ids(await overlapping(jan(15), feb(15))), [existing.id]);
                assert.deepEqual(ids(await overlapping(jan(10), jan(11))), [existing.id]);
                assert.deepEqual(ids(await overlapping(new Date("2025-12-01T00:00:00Z"), jan(1))), []);
                assert.deepEqual(ids(await overlapping(feb(1), feb(20))), []);
                assert.deepEqual(
                    await budgetRepository.findOverlapping(randomUUID(), FIXTURE_CATEGORY_ID, jan(1), feb(1)),
                    [],
                );
                assert.deepEqual(await budgetRepository.findOverlapping(NOT_A_UUID, NOT_A_UUID, jan(1), feb(1)), []);
            }));

        void test("search filtra por hogar, categoría y solape con el rango, y combina filtros", () =>
            withBackend(async ({ budgetRepository, groupRepository, expenseCategoryRepository }) => {
                const otherGroup = newGroup();
                const otherCategory = newCategory("Otra");
                await groupRepository.save(otherGroup);
                await expenseCategoryRepository.save(otherCategory);
                const january = newBudget({ periodStart: jan(1), periodEnd: feb(1) });
                const february = newBudget({ periodStart: feb(1), periodEnd: new Date(Date.UTC(2026, 2, 1, 6)) });
                const otherCat = newBudget({ categoryId: otherCategory.id, periodStart: jan(1), periodEnd: feb(1) });
                const elsewhere = newBudget({ groupId: otherGroup.id });
                for (const budget of [january, february, otherCat, elsewhere]) await budgetRepository.save(budget);
                const run = (extra: Partial<Parameters<typeof budgetRepository.search>[0]>) =>
                    budgetRepository.search({
                        groupId: DEMO_GROUP_ID,
                        page: 1,
                        limit: 10,
                        sortBy: "createdAt",
                        order: "asc",
                        ...extra,
                    });
                assert.deepEqual(ids((await run({})).items), [january.id, february.id, otherCat.id]);
                assert.deepEqual(ids((await run({ categoryId: otherCategory.id })).items), [otherCat.id]);
                assert.deepEqual(ids((await run({ from: jan(1), to: feb(1) })).items), [january.id, otherCat.id]);
                assert.deepEqual(ids((await run({ from: feb(1), to: feb(10) })).items), [february.id]);
                assert.deepEqual(
                    ids((await run({ categoryId: FIXTURE_CATEGORY_ID, from: jan(31), to: feb(2) })).items),
                    [january.id, february.id],
                );
                assert.deepEqual(
                    await run({ from: new Date("2027-01-01T00:00:00Z"), to: new Date("2027-02-01T00:00:00Z") }),
                    {
                        items: [],
                        total: 0,
                    },
                );
                assert.deepEqual(await budgetRepository.search({ groupId: NOT_A_UUID, page: 1, limit: 5 }), {
                    items: [],
                    total: 0,
                });
            }));

        void test("search ordena por cada campo con desempate por inserción y pagina con total", () =>
            withBackend(async ({ budgetRepository }) => {
                const first = newBudget({ limitAmountInCents: 300, periodStart: jan(10), periodEnd: jan(20) });
                const second = newBudget({
                    limitAmountInCents: 100,
                    periodStart: jan(1),
                    periodEnd: jan(5),
                    createdAt: UPDATED_AT,
                });
                const third = newBudget({ limitAmountInCents: 300, periodStart: feb(1), periodEnd: feb(5) });
                for (const budget of [first, second, third]) await budgetRepository.save(budget);
                const order = async (
                    sortBy: "periodStart" | "limitAmountInCents" | "createdAt",
                    direction: "asc" | "desc",
                ) =>
                    ids(
                        (
                            await budgetRepository.search({
                                groupId: DEMO_GROUP_ID,
                                page: 1,
                                limit: 10,
                                sortBy,
                                order: direction,
                            })
                        ).items,
                    );
                assert.deepEqual(await order("periodStart", "asc"), [second.id, first.id, third.id]);
                assert.deepEqual(await order("periodStart", "desc"), [third.id, first.id, second.id]);
                assert.deepEqual(await order("limitAmountInCents", "asc"), [second.id, first.id, third.id]);
                assert.deepEqual(await order("limitAmountInCents", "desc"), [third.id, first.id, second.id]);
                assert.deepEqual(await order("createdAt", "asc"), [first.id, third.id, second.id]);
                assert.deepEqual(await order("createdAt", "desc"), [second.id, third.id, first.id]);
                const pages = [];
                for (const page of [1, 2, 3]) {
                    pages.push(
                        await budgetRepository.search({
                            groupId: DEMO_GROUP_ID,
                            page,
                            limit: 2,
                            sortBy: "periodStart",
                            order: "asc",
                        }),
                    );
                }
                assert.deepEqual(
                    pages.map((result) => [result.items.length, result.total]),
                    [
                        [2, 3],
                        [1, 3],
                        [0, 3],
                    ],
                );
            }));

        void test("existsForCategory distingue categorías con y sin presupuesto", () =>
            withBackend(async ({ budgetRepository }) => {
                assert.equal(await budgetRepository.existsForCategory(FIXTURE_CATEGORY_ID), false);
                await budgetRepository.save(newBudget());
                assert.equal(await budgetRepository.existsForCategory(FIXTURE_CATEGORY_ID), true);
                assert.equal(await budgetRepository.existsForCategory(randomUUID()), false);
                assert.equal(await budgetRepository.existsForCategory(NOT_A_UUID), false);
            }));

        void test("lockForCreation se resuelve dentro de la unidad de trabajo y un fallo revierte el presupuesto", () =>
            withBackend(async ({ budgetRepository, unitOfWork }) => {
                const budget = newBudget();
                await assert.rejects(
                    unitOfWork.run(async () => {
                        await budgetRepository.lockForCreation(DEMO_GROUP_ID, FIXTURE_CATEGORY_ID);
                        await budgetRepository.save(budget);
                        throw new Error("boom");
                    }),
                    /boom/,
                );
                assert.equal(await budgetRepository.findById(budget.id), null);
            }));
    });

    void describe("unit of work across the group entities", () => {
        void test("si la operación falla se revierten las seis colecciones", () =>
            withBackend(async (repos) => {
                const group = newGroup();
                const category = newCategory("Efímera");
                const expense = newExpense({ groupId: group.id, categoryId: category.id });
                const share = newParticipation(expense.id, OTHER_USER_ID);
                const settlement = newSettlement({ groupId: group.id });
                const failure = new Error("boom");
                await assert.rejects(
                    repos.unitOfWork.run(async () => {
                        await repos.groupRepository.save(group);
                        await repos.groupMembershipRepository.save(
                            new GroupMembership({
                                groupId: group.id,
                                userId: DEMO_USER_ID,
                                role: GroupRole.GROUP_ADMIN,
                            }),
                        );
                        await repos.expenseCategoryRepository.save(category);
                        await repos.expenseRepository.save(expense);
                        await repos.expenseParticipationRepository.save(share);
                        await repos.settlementRepository.save(settlement);
                        throw failure;
                    }),
                    (thrown) => thrown === failure,
                );
                assert.equal(await repos.groupRepository.findById(group.id), null);
                assert.equal(await repos.groupMembershipRepository.find(group.id, DEMO_USER_ID), null);
                assert.equal(await repos.expenseCategoryRepository.findById(category.id), null);
                assert.equal(await repos.expenseRepository.findById(expense.id), null);
                assert.equal(await repos.expenseParticipationRepository.findById(share.id), null);
                assert.equal(await repos.settlementRepository.findById(settlement.id), null);
            }));

        void test("una violación de unicidad dentro de la operación deshace también lo escrito antes", () =>
            withBackend(async (repos) => {
                const expense = newExpense();
                const original = newParticipation(expense.id, OTHER_USER_ID);
                await repos.expenseRepository.save(expense);
                await repos.expenseParticipationRepository.save(original);
                const added = newParticipation(expense.id, DEMO_USER_ID);
                await assert.rejects(
                    repos.unitOfWork.run(async () => {
                        await repos.expenseParticipationRepository.save(added);
                        await repos.expenseParticipationRepository.save(newParticipation(expense.id, OTHER_USER_ID));
                    }),
                    UniqueConstraintViolationError,
                );
                assert.deepEqual(ids(await repos.expenseParticipationRepository.findByExpense(expense.id)), [
                    original.id,
                ]);
            }));

        void test("las escrituras confirmadas son visibles tras resolver la operación", () =>
            withBackend(async (repos) => {
                const expense = newExpense();
                const share = newParticipation(expense.id, OTHER_USER_ID);
                await repos.unitOfWork.run(async () => {
                    await repos.expenseRepository.save(expense);
                    await repos.expenseParticipationRepository.save(share);
                });
                assert.ok(await repos.expenseRepository.findById(expense.id));
                assert.ok(await repos.expenseParticipationRepository.findById(share.id));
            }));
    });

    void describe("soft delete", () => {
        void test("el borrado lógico de un grupo devuelve true una vez, oculta el grupo y lo conserva con includeDeleted", () =>
            withBackend(async ({ groupRepository }) => {
                const group = newGroup();
                await groupRepository.save(group);
                assert.equal(await groupRepository.softDelete(group.id, DELETED_AT), true);
                assert.equal(await groupRepository.softDelete(group.id, DELETED_AT), false);
                assert.equal(await groupRepository.findById(group.id), null);
                const hidden = await groupRepository.findById(group.id, { includeDeleted: true });
                assert.ok(hidden);
                assert.equal(hidden.deletedAt?.toISOString(), DELETED_AT.toISOString());
                assert.equal(hidden.updatedAt.toISOString(), DELETED_AT.toISOString());
                assert.equal(hidden.name, "Hogar");
                assert.equal(await groupRepository.softDelete(randomUUID(), DELETED_AT), false);
                assert.equal(await groupRepository.softDelete(NOT_A_UUID, DELETED_AT), false);
            }));

        void test("list y findByUser excluyen los grupos eliminados y list los incluye con includeDeleted", () =>
            withBackend(async ({ groupRepository, groupMembershipRepository }) => {
                const gone = newGroup({ name: "Eliminado" });
                await groupRepository.save(gone);
                await groupMembershipRepository.save(
                    new GroupMembership({ groupId: gone.id, userId: DEMO_USER_ID, role: GroupRole.GROUP_ADMIN }),
                );
                await groupRepository.softDelete(gone.id, DELETED_AT);
                assert.deepEqual(ids((await groupRepository.list({ page: 1, limit: 10 })).items), [DEMO_GROUP_ID]);
                assert.equal((await groupRepository.list({ page: 1, limit: 10 })).total, 1);
                assert.deepEqual(
                    ids((await groupRepository.list({ page: 1, limit: 10, includeDeleted: true })).items),
                    [DEMO_GROUP_ID, gone.id],
                );
                assert.deepEqual(ids(await groupRepository.findByUser(DEMO_USER_ID)), [DEMO_GROUP_ID]);
                assert.deepEqual(
                    (await groupMembershipRepository.findByUser(DEMO_USER_ID)).map((member) => member.groupId),
                    [DEMO_GROUP_ID, gone.id],
                );
            }));

        void test("guardar un grupo activo sobre uno eliminado no lo resucita y guardar uno eliminado sobre uno activo no lo borra", () =>
            withBackend(async ({ groupRepository }) => {
                const group = newGroup();
                await groupRepository.save(group);
                const staleActive = await groupRepository.findById(group.id);
                assert.ok(staleActive);
                await groupRepository.softDelete(group.id, DELETED_AT);
                staleActive.rename("Editado a destiempo");
                await groupRepository.save(staleActive);
                assert.equal(await groupRepository.findById(group.id), null);
                const hidden = await groupRepository.findById(group.id, { includeDeleted: true });
                assert.equal(hidden?.name, "Editado a destiempo");
                assert.equal(hidden.deletedAt?.toISOString(), DELETED_AT.toISOString());

                const active = newGroup();
                await groupRepository.save(active);
                await groupRepository.save(
                    Group.restore({
                        id: active.id,
                        name: active.name,
                        description: null,
                        createdBy: active.createdBy,
                        createdAt: active.createdAt,
                        updatedAt: active.updatedAt,
                        deletedAt: DELETED_AT,
                    }),
                );
                assert.ok(await groupRepository.findById(active.id));
            }));

        void test("se admite guardar una entidad que ya llega marcada como eliminada", () =>
            withBackend(async ({ groupRepository }) => {
                const born = Group.restore({ ...newGroupProps(), deletedAt: DELETED_AT });
                await groupRepository.save(born);
                assert.equal(await groupRepository.findById(born.id), null);
                assert.equal((await groupRepository.findById(born.id, { includeDeleted: true }))?.id, born.id);
            }));

        void test("el borrado lógico de un gasto lo oculta de findById, search, listByGroup y totales", () =>
            withBackend(async ({ expenseRepository }) => {
                const keep = newExpense({ date: new Date("2026-05-02T00:00:00.000Z") });
                const gone = newExpense({ date: new Date("2026-05-03T00:00:00.000Z") });
                await expenseRepository.save(keep);
                await expenseRepository.save(gone);
                assert.equal(await expenseRepository.softDelete(gone.id, DELETED_AT), true);
                assert.equal(await expenseRepository.softDelete(gone.id, DELETED_AT), false);
                assert.equal(await expenseRepository.softDelete(NOT_A_UUID, DELETED_AT), false);
                assert.equal(await expenseRepository.softDelete(randomUUID(), DELETED_AT), false);
                assert.equal(await expenseRepository.findById(gone.id), null);
                const search = await expenseRepository.search({ page: 1, limit: 10 });
                assert.deepEqual([ids(search.items), search.total], [[keep.id], 1]);
                assert.deepEqual(ids(await expenseRepository.listByGroup(DEMO_GROUP_ID)), [keep.id]);
                const all = await expenseRepository.search({ page: 1, limit: 10, includeDeleted: true });
                assert.deepEqual([ids(all.items), all.total], [[gone.id, keep.id], 2]);
                const hidden = await expenseRepository.findById(gone.id, { includeDeleted: true });
                assert.equal(hidden?.deletedAt?.toISOString(), DELETED_AT.toISOString());
                assert.equal(hidden.updatedAt.toISOString(), DELETED_AT.toISOString());
                assert.equal(hidden.amount.amountInCents, 1_500);
            }));

        void test("guardar un gasto sobre uno eliminado no lo resucita", () =>
            withBackend(async ({ expenseRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                await expenseRepository.softDelete(expense.id, DELETED_AT);
                await expenseRepository.save(expense.with({ notes: "tarde" }));
                assert.equal(await expenseRepository.findById(expense.id), null);
                const hidden = await expenseRepository.findById(expense.id, { includeDeleted: true });
                assert.equal(hidden?.notes, "tarde");
                assert.equal(hidden.deletedAt?.toISOString(), DELETED_AT.toISOString());
            }));

        void test("el borrado lógico de una participación la oculta y permite añadir de nuevo al participante", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const share = newParticipation(expense.id, OTHER_USER_ID);
                await expenseParticipationRepository.save(share);
                assert.equal(await expenseParticipationRepository.softDelete(share.id, DELETED_AT), true);
                assert.equal(await expenseParticipationRepository.softDelete(share.id, DELETED_AT), false);
                assert.equal(await expenseParticipationRepository.softDelete(NOT_A_UUID, DELETED_AT), false);
                assert.equal(await expenseParticipationRepository.findById(share.id), null);
                assert.deepEqual(await expenseParticipationRepository.findByExpense(expense.id), []);
                assert.deepEqual(await expenseParticipationRepository.findByExpenseIds([expense.id]), []);
                assert.equal((await expenseParticipationRepository.list({ page: 1, limit: 10 })).total, 0);
                const hidden = await expenseParticipationRepository.findById(share.id, { includeDeleted: true });
                assert.equal(hidden?.deletedAt?.toISOString(), DELETED_AT.toISOString());

                const again = newParticipation(expense.id, OTHER_USER_ID, 300);
                await expenseParticipationRepository.save(again);
                assert.deepEqual(ids(await expenseParticipationRepository.findByExpense(expense.id)), [again.id]);
                await assert.rejects(
                    expenseParticipationRepository.save(newParticipation(expense.id, OTHER_USER_ID)),
                    UniqueConstraintViolationError,
                );
                const listed = await expenseParticipationRepository.list({ page: 1, limit: 10, includeDeleted: true });
                assert.deepEqual(ids(listed.items), [share.id, again.id]);
            }));

        void test("list de participaciones por grupo respeta includeDeleted sobre la participación", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const share = newParticipation(expense.id, OTHER_USER_ID);
                await expenseParticipationRepository.save(share);
                await expenseRepository.softDelete(expense.id, DELETED_AT);
                const byGroup = await expenseParticipationRepository.list({
                    page: 1,
                    limit: 10,
                    groupId: DEMO_GROUP_ID,
                });
                assert.deepEqual(ids(byGroup.items), [share.id]);
                await expenseParticipationRepository.softDelete(share.id, DELETED_AT);
                assert.equal(
                    (await expenseParticipationRepository.list({ page: 1, limit: 10, groupId: DEMO_GROUP_ID })).total,
                    0,
                );
                assert.equal(
                    (
                        await expenseParticipationRepository.list({
                            page: 1,
                            limit: 10,
                            groupId: DEMO_GROUP_ID,
                            includeDeleted: true,
                        })
                    ).total,
                    1,
                );
            }));

        void test("softDeleteByExpense marca solo las participaciones activas de ese gasto y devuelve cuántas", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const target = newExpense();
                const untouched = newExpense();
                await expenseRepository.save(target);
                await expenseRepository.save(untouched);
                const a = newParticipation(target.id, DEMO_USER_ID);
                const b = newParticipation(target.id, OTHER_USER_ID);
                const c = newParticipation(untouched.id, OTHER_USER_ID);
                for (const share of [a, b, c]) await expenseParticipationRepository.save(share);
                await expenseParticipationRepository.softDelete(a.id, DELETED_AT);
                assert.equal(await expenseParticipationRepository.softDeleteByExpense(target.id, DELETED_AT), 1);
                assert.equal(await expenseParticipationRepository.softDeleteByExpense(target.id, DELETED_AT), 0);
                assert.equal(await expenseParticipationRepository.softDeleteByExpense(NOT_A_UUID, DELETED_AT), 0);
                assert.equal(await expenseParticipationRepository.softDeleteByExpense(randomUUID(), DELETED_AT), 0);
                assert.deepEqual(await expenseParticipationRepository.findByExpense(target.id), []);
                assert.deepEqual(ids(await expenseParticipationRepository.findByExpense(untouched.id)), [c.id]);
                assert.equal(
                    (
                        await expenseParticipationRepository.findById(b.id, { includeDeleted: true })
                    )?.deletedAt?.toISOString(),
                    DELETED_AT.toISOString(),
                );
            }));

        void test("el borrado lógico de una liquidación la oculta de findById y search y se ve con includeDeleted", () =>
            withBackend(async ({ settlementRepository }) => {
                const keep = newSettlement();
                const gone = newSettlement();
                await settlementRepository.save(keep);
                await settlementRepository.save(gone);
                assert.equal(await settlementRepository.softDelete(gone.id, DELETED_AT), true);
                assert.equal(await settlementRepository.softDelete(gone.id, DELETED_AT), false);
                assert.equal(await settlementRepository.softDelete(NOT_A_UUID, DELETED_AT), false);
                assert.equal(await settlementRepository.findById(gone.id), null);
                const visible = await settlementRepository.search({ page: 1, limit: 10 });
                assert.deepEqual([ids(visible.items), visible.total], [[keep.id], 1]);
                const all = await settlementRepository.search({ page: 1, limit: 10, includeDeleted: true });
                assert.deepEqual([ids(all.items), all.total], [[keep.id, gone.id], 2]);
                const hidden = await settlementRepository.findById(gone.id, { includeDeleted: true });
                assert.equal(hidden?.deletedAt?.toISOString(), DELETED_AT.toISOString());
                assert.equal(hidden.updatedAt.toISOString(), DELETED_AT.toISOString());
                await settlementRepository.save(gone.with({ notes: "tarde" }));
                assert.equal(await settlementRepository.findById(gone.id), null);
            }));

        void test("un usuario se elimina físicamente y borrar de nuevo o con id no UUID no falla", () =>
            withBackend(async ({ userRepository }) => {
                const userId = randomUUID();
                await userRepository.save(
                    User.create({ id: userId, email: "gone@example.test", passwordHash: "x", name: "G" }),
                );
                await userRepository.delete(userId);
                await userRepository.delete(userId);
                await userRepository.delete(NOT_A_UUID);
                assert.equal(await userRepository.findById(userId), null);
                assert.equal(await userRepository.findByEmail("gone@example.test"), null);
                assert.ok(await userRepository.findById(DEMO_USER_ID));
            }));
    });

    void describe("ordering, status lists and member listing", () => {
        const at = (second: number): Date => new Date(Date.UTC(2026, 3, 1, 0, 0, second));

        void test("search de gastos ordena por cada campo en ambas direcciones con desempate por inserción", () =>
            withBackend(async ({ expenseRepository }) => {
                const first = newExpense({ amountInCents: 200, date: at(10), createdAt: at(3) });
                const second = newExpense({ amountInCents: 100, date: at(20), createdAt: at(3) });
                const third = newExpense({ amountInCents: 200, date: at(10), createdAt: at(1) });
                for (const expense of [first, second, third]) await expenseRepository.save(expense);
                const order = async (
                    sortBy: "id" | "date" | "amountInCents" | "createdAt",
                    direction?: "asc" | "desc",
                ) =>
                    ids(
                        (
                            await expenseRepository.search({
                                page: 1,
                                limit: 10,
                                groupId: DEMO_GROUP_ID,
                                sortBy,
                                order: direction,
                            })
                        ).items,
                    );
                assert.deepEqual(await order("date"), [second.id, third.id, first.id]);
                assert.deepEqual(await order("date", "asc"), [first.id, third.id, second.id]);
                assert.deepEqual(await order("amountInCents", "asc"), [second.id, first.id, third.id]);
                assert.deepEqual(await order("amountInCents", "desc"), [third.id, first.id, second.id]);
                assert.deepEqual(await order("createdAt", "asc"), [third.id, first.id, second.id]);
                assert.deepEqual(await order("createdAt", "desc"), [second.id, first.id, third.id]);
                const byId = [first.id, second.id, third.id].sort();
                assert.deepEqual(await order("id", "asc"), byId);
                assert.deepEqual(await order("id", "desc"), [...byId].reverse());
                const paged = await expenseRepository.search({
                    page: 2,
                    limit: 2,
                    groupId: DEMO_GROUP_ID,
                    sortBy: "amountInCents",
                    order: "asc",
                });
                assert.deepEqual([ids(paged.items), paged.total], [[third.id], 3]);
            }));

        void test("search de liquidaciones filtra por lista de estados, la combina con status y ordena por texto con punto de código", () =>
            withBackend(async ({ settlementRepository }) => {
                const byStatus = new Map<SettlementStatus, SettlementPayment>();
                let tick = 0;
                for (const status of Object.values(SettlementStatus)) {
                    tick += 1;
                    const settlement = newSettlement({ status, amountInCents: 100 * tick, createdAt: at(tick) });
                    byStatus.set(status, settlement);
                    await settlementRepository.save(settlement);
                }
                const idOf = (status: SettlementStatus): string => byStatus.get(status)?.id ?? "";
                const search = async (query: Partial<Parameters<typeof settlementRepository.search>[0]>) =>
                    settlementRepository.search({ page: 1, limit: 10, groupId: DEMO_GROUP_ID, ...query });
                const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } =
                    SettlementStatus;
                const live = [CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW];
                assert.deepEqual(ids((await search({ statuses: live })).items), live.map(idOf));
                assert.deepEqual(ids((await search({ statuses: [VERIFIED_SETTLED, CANCELLED] })).items), [
                    idOf(VERIFIED_SETTLED),
                    idOf(CANCELLED),
                ]);
                assert.deepEqual(await search({ statuses: [] }), { items: [], total: 0 });
                assert.deepEqual(ids((await search({ statuses: live, status: NOTIFIED })).items), [idOf(NOTIFIED)]);
                assert.equal((await search({ statuses: [CANCELLED], status: NOTIFIED })).total, 0);
                const textual = await search({ sortBy: "status", order: "asc" });
                assert.deepEqual(
                    textual.items.map((item) => item.status),
                    [CALCULATED_PENDING, CANCELLED, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED],
                );
                assert.deepEqual(
                    (await search({ sortBy: "status", order: "desc", statuses: live })).items.map(
                        (item) => item.status,
                    ),
                    [PAID_UNDER_REVIEW, NOTIFIED, CALCULATED_PENDING],
                );
                assert.deepEqual(
                    (await search({ sortBy: "amountInCents", order: "desc", limit: 2 })).items.map(
                        (item) => item.amount.amountInCents,
                    ),
                    [500, 400],
                );
                assert.deepEqual(ids((await search({ sortBy: "createdAt", order: "desc", limit: 1, page: 2 })).items), [
                    idOf(VERIFIED_SETTLED),
                ]);
                const byId = Object.values(SettlementStatus).map(idOf).sort();
                assert.deepEqual(ids((await search({ sortBy: "id", order: "asc" })).items), byId);
            }));

        void test("list de participaciones ordena por monto, creación e id con desempate por inserción", () =>
            withBackend(async ({ expenseRepository, expenseParticipationRepository }) => {
                const expense = newExpense();
                await expenseRepository.save(expense);
                const low = newParticipation(expense.id, DEMO_USER_ID, 100, at(5));
                const high = newParticipation(expense.id, OTHER_USER_ID, 300, at(5));
                const extra = newExpense();
                await expenseRepository.save(extra);
                const tail = newParticipation(extra.id, DEMO_USER_ID, 300, at(1));
                for (const share of [low, high, tail]) await expenseParticipationRepository.save(share);
                const order = async (
                    sortBy: "id" | "amountInCents" | "createdAt" | undefined,
                    direction?: "asc" | "desc",
                ) =>
                    ids(
                        (
                            await expenseParticipationRepository.list({
                                page: 1,
                                limit: 10,
                                groupId: DEMO_GROUP_ID,
                                sortBy,
                                order: direction,
                            })
                        ).items,
                    );
                assert.deepEqual(await order(undefined), [tail.id, low.id, high.id]);
                assert.deepEqual(await order("amountInCents", "desc"), [tail.id, high.id, low.id]);
                assert.deepEqual(await order("amountInCents", "asc"), [low.id, high.id, tail.id]);
                assert.deepEqual(await order("createdAt", "asc"), [tail.id, low.id, high.id]);
                assert.deepEqual(await order("createdAt", "desc"), [high.id, low.id, tail.id]);
                const byId = [low.id, high.id, tail.id].sort();
                assert.deepEqual(await order("id", "asc"), byId);
                assert.deepEqual(await order("id", "desc"), [...byId].reverse());
            }));

        void test("list de hogares ordena por nombre con punto de código, fechas e id", () =>
            withBackend(async ({ groupRepository }) => {
                const names = ["beta", "Alfa", "álamo", "Zeta", "alfa"];
                const created = names.map((name, index) =>
                    newGroup({ name, createdAt: at(10 - index), updatedAt: at(index) }),
                );
                for (const group of created) await groupRepository.save(group);
                const order = async (
                    sortBy: "id" | "name" | "createdAt" | "updatedAt" | undefined,
                    direction?: "asc" | "desc",
                ) =>
                    (
                        await groupRepository.list({
                            page: 1,
                            limit: 20,
                            createdBy: DEMO_USER_ID,
                            sortBy,
                            order: direction,
                        })
                    ).items
                        .map((group) => group.name)
                        .filter((name) => names.includes(name));
                const byCreation = ["alfa", "Zeta", "álamo", "Alfa", "beta"];
                assert.deepEqual(await order("name", "asc"), ["Alfa", "Zeta", "alfa", "beta", "álamo"]);
                assert.deepEqual(await order("name", "desc"), ["álamo", "beta", "alfa", "Zeta", "Alfa"]);
                assert.deepEqual(await order("createdAt", "asc"), byCreation);
                assert.deepEqual(await order("createdAt", "desc"), [...byCreation].reverse());
                assert.deepEqual(await order("updatedAt", "desc"), byCreation);
                assert.deepEqual(await order(undefined), byCreation);
                const byId = (await groupRepository.list({ page: 1, limit: 20, sortBy: "id", order: "asc" })).items;
                assert.deepEqual(ids(byId), ids(byId).sort());
            }));

        void test("list de categorías ordena por nombre con punto de código, creación e id", () =>
            withBackend(async ({ expenseCategoryRepository }) => {
                const names = ["beta", "Alfa", "álamo", "Zeta"];
                for (const [index, name] of names.entries()) {
                    await expenseCategoryRepository.save(newCategory(name, at(10 - index)));
                }
                const order = async (sortBy: "id" | "name" | "createdAt" | undefined, direction?: "asc" | "desc") =>
                    (await expenseCategoryRepository.list({ page: 1, limit: 50, sortBy, order: direction })).items
                        .map((category) => category.name)
                        .filter((name) => names.includes(name));
                assert.deepEqual(await order("name", "asc"), ["Alfa", "Zeta", "beta", "álamo"]);
                assert.deepEqual(await order("name", "desc"), ["álamo", "beta", "Zeta", "Alfa"]);
                assert.deepEqual(await order("createdAt", "asc"), ["Zeta", "álamo", "Alfa", "beta"]);
                assert.deepEqual(await order("createdAt", "desc"), ["beta", "Alfa", "álamo", "Zeta"]);
                assert.deepEqual(await order(undefined), ["Zeta", "álamo", "Alfa", "beta"]);
                const byId = (await expenseCategoryRepository.list({ page: 1, limit: 50, sortBy: "id", order: "desc" }))
                    .items;
                assert.deepEqual(ids(byId), ids(byId).sort().reverse());
                const paged = await expenseCategoryRepository.list({ page: 2, limit: 2, sortBy: "name", order: "asc" });
                assert.equal(paged.items.length, 2);
            }));

        void test("listByMember devuelve solo los hogares activos del miembro con orden, paginación y total", () =>
            withBackend(async ({ groupRepository, groupMembershipRepository }) => {
                const mine = [
                    newGroup({ name: "Casa", createdAt: at(3) }),
                    newGroup({ name: "Oficina", createdAt: at(2) }),
                    newGroup({ name: "Viaje", createdAt: at(1) }),
                ];
                const foreign = newGroup({ name: "Ajeno", createdBy: OTHER_USER_ID });
                const gone = newGroup({ name: "Eliminado" });
                for (const group of [...mine, foreign, gone]) await groupRepository.save(group);
                for (const group of [...mine, gone]) {
                    await groupMembershipRepository.save(
                        new GroupMembership({ groupId: group.id, userId: DEMO_USER_ID, role: GroupRole.MEMBER }),
                    );
                }
                await groupRepository.softDelete(gone.id, DELETED_AT);
                const listed = async (query: Partial<Parameters<typeof groupRepository.listByMember>[1]>) =>
                    groupRepository.listByMember(DEMO_USER_ID, { page: 1, limit: 10, ...query });
                const namesOf = (page: { items: { name: string }[] }): string[] =>
                    page.items.map((group) => group.name);
                const everything = await listed({});
                assert.deepEqual(namesOf(everything), ["Casa demo", "Viaje", "Oficina", "Casa"]);
                assert.equal(everything.total, 4);
                assert.deepEqual(namesOf(await listed({ sortBy: "name", order: "desc" })), [
                    "Viaje",
                    "Oficina",
                    "Casa demo",
                    "Casa",
                ]);
                assert.deepEqual(namesOf(await listed({ sortBy: "createdAt", order: "desc" })), [
                    "Casa",
                    "Oficina",
                    "Viaje",
                    "Casa demo",
                ]);
                const second = await listed({ sortBy: "name", order: "asc", limit: 3, page: 2 });
                assert.deepEqual([namesOf(second), second.total], [["Viaje"], 4]);
                assert.deepEqual(await listed({ page: 5 }), { items: [], total: 4 });
                assert.deepEqual(namesOf(await groupRepository.listByMember(OTHER_USER_ID, { page: 1, limit: 10 })), [
                    "Casa demo",
                ]);
                assert.deepEqual(await groupRepository.listByMember(NOT_A_UUID, { page: 1, limit: 10 }), {
                    items: [],
                    total: 0,
                });
                assert.equal((await listed({ includeDeleted: true })).total, 5);
            }));
    });
}

function newGroupProps() {
    return {
        id: randomUUID(),
        name: "Nacido eliminado",
        description: null,
        createdBy: DEMO_USER_ID,
        createdAt: CREATED_AT,
        updatedAt: UPDATED_AT,
    };
}
