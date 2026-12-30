import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { CreateExpenseForGroup } from "../../src/application/use-cases/expenses/create-expense-for-group.js";
import { SplitExpense } from "../../src/application/use-cases/expenses/split-expense.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import {
    ForeignKeyViolationError,
    IdempotencyConflictError,
    UniqueConstraintViolationError,
} from "../../src/domain/errors.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { categoryResolver } from "../support/category-resolver.js";

const SECOND_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MISSING = "99999999-9999-4999-8999-999999999999";
const KEY = "clave-gasto-0001";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

function splitter(repos: ContractRepositories): SplitExpense {
    return new SplitExpense(
        new CreateExpenseForGroup(
            repos.groupRepository,
            repos.groupMembershipRepository,
            categoryResolver(repos),
            new CreateExpense(
                repos.expenseRepository,
                repos.expenseParticipationRepository,
                new CrossBalanceLedger(repos.crossBalanceRepository),
                repos.unitOfWork,
            ),
            repos.unitOfWork,
            undefined,
            undefined,
            {
                requests: repos.expenseRequestRepository,
                expenses: repos.expenseRepository,
                participations: repos.expenseParticipationRepository,
            },
        ),
    );
}

const input = (groupId: string, idempotencyKey: string = KEY) => ({
    context: { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER },
    groupId,
    categoryId: FIXTURE_CATEGORY_ID,
    description: "Cena",
    amountInCents: 1_000,
    split: { type: "equal" as const, participants: [{ userId: DEMO_USER_ID }] },
    idempotencyKey,
});

const count = async (repos: ContractRepositories) =>
    (await repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true })).total;

void test("R10: la solicitud se guarda y lee; la PK y las claves foráneas se hacen cumplir", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const { expense } = await splitter(repos).execute(input(DEMO_GROUP_ID));
    const saved = await repos.expenseRequestRepository.find(DEMO_USER_ID, KEY);
    assert.equal(saved?.expenseId, expense.id);
    assert.equal(saved.fingerprint.length, 64);
    await assert.rejects(repos.expenseRequestRepository.save(saved), UniqueConstraintViolationError);
    await assert.rejects(
        repos.expenseRequestRepository.save({ ...saved, key: "clave-gasto-0002", expenseId: MISSING }),
        ForeignKeyViolationError,
    );
    await assert.rejects(repos.expenseRequestRepository.save({ ...saved, userId: MISSING }), ForeignKeyViolationError);
});

void test("R11: envíos concurrentes crean un solo gasto con un solo folio", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const useCase = splitter(repos);
    const results = await Promise.all([1, 2, 3].map(() => useCase.execute(input(DEMO_GROUP_ID))));
    assert.deepEqual(results.map((result) => result.replayed).sort(), [false, true, true]);
    assert.equal(new Set(results.map((result) => result.expense.id)).size, 1);
    assert.equal(await count(repos), 1);
});

void test("R11 y R12: la misma clave en dos hogares a la vez deja un gasto y el otro recibe conflicto", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await repos.groupRepository.save(Group.create({ id: SECOND_GROUP, name: "Otra", createdBy: DEMO_USER_ID }));
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: SECOND_GROUP, userId: DEMO_USER_ID, role: GroupRole.GROUP_ADMIN }),
    );
    const useCase = splitter(repos);
    const results = await Promise.allSettled([DEMO_GROUP_ID, SECOND_GROUP].map((id) => useCase.execute(input(id))));
    const rejected = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0] instanceof IdempotencyConflictError, String(rejected[0]));
    assert.equal(await count(repos), 1);
});

void test("R8: sumAmounts suma solo los vigentes que cumplen el filtro y devuelve 0 sin resultados", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const useCase = splitter(repos);
    const first = await useCase.execute(input(DEMO_GROUP_ID, "clave-suma-0001"));
    await useCase.execute({ ...input(DEMO_GROUP_ID, "clave-suma-0002"), amountInCents: 250 });
    const expenses = repos.expenseRepository;
    assert.equal(await expenses.sumAmounts({ groupId: DEMO_GROUP_ID }), 1_250);
    assert.equal(await expenses.sumAmounts({ groupId: DEMO_GROUP_ID, from: new Date("2100-01-01") }), 0);
    assert.equal(await expenses.sumAmounts({ groupId: DEMO_GROUP_ID, categoryId: MISSING }), 0);
    assert.equal(await expenses.sumAmounts({ groupId: "no-es-uuid" }), 0);
    await expenses.softDelete(first.expense.id, new Date());
    assert.equal(await expenses.sumAmounts({ groupId: DEMO_GROUP_ID }), 250);
});

void test("R14: deleteByUser borra las solicitudes del usuario y no las de otros ni sus gastos", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const { expense } = await splitter(repos).execute(input(DEMO_GROUP_ID));
    const request = { key: KEY, fingerprint: "x", expenseId: expense.id, createdAt: new Date() };
    await repos.expenseRequestRepository.save({ ...request, userId: OTHER_USER_ID });
    await repos.expenseRequestRepository.deleteByUser(DEMO_USER_ID);
    assert.equal(await repos.expenseRequestRepository.find(DEMO_USER_ID, KEY), null);
    assert.ok(await repos.expenseRequestRepository.find(OTHER_USER_ID, KEY));
    assert.equal(await count(repos), 1);
});
