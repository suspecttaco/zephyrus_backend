import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { CreateBudget } from "../src/application/use-cases/budgets/create-budget.js";
import { ListBudgets } from "../src/application/use-cases/budgets/list-budgets.js";
import { ArchiveScopedCategory } from "../src/application/use-cases/categories/archive-scoped-category.js";
import { HouseholdCategoryAccess } from "../src/application/use-cases/categories/category-access.js";
import { categoryResolver } from "./support/category-resolver.js";
import { Budget } from "../src/domain/entities/budget.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    CategoryConflictError,
    ForbiddenError,
    InvalidBudgetPeriodError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const start = new Date("2026-03-01T06:00:00.000Z");
const end = new Date("2026-04-01T06:00:00.000Z");

void test("R2: Budget.create exige límite positivo y periodo ordenado, y restore conserva todos los campos", () => {
    const props = {
        id: randomUUID(),
        groupId: randomUUID(),
        categoryId: randomUUID(),
        createdBy: randomUUID(),
        limitAmountInCents: 1500,
        periodStart: start,
        periodEnd: end,
    };
    const budget = Budget.create(props);
    assert.equal(budget.limitAmount.amountInCents, 1500);
    assert.equal(budget.createdBy, props.createdBy);
    assert.throws(() => Budget.create({ ...props, limitAmountInCents: 0 }), InvalidBudgetPeriodError);
    assert.throws(() => Budget.create({ ...props, limitAmountInCents: -1 }), InvalidBudgetPeriodError);
    assert.throws(() => Budget.create({ ...props, periodEnd: start }), InvalidBudgetPeriodError);
    assert.throws(
        () => Budget.create({ ...props, periodEnd: new Date(start.getTime() - 1) }),
        InvalidBudgetPeriodError,
    );

    const createdAt = new Date("2026-02-03T04:05:06.789Z");
    const restored = Budget.restore({ ...props, createdAt });
    assert.deepEqual(
        [restored.id, restored.groupId, restored.categoryId, restored.createdBy],
        [props.id, props.groupId, props.categoryId, props.createdBy],
    );
    assert.equal(restored.createdAt.toISOString(), createdAt.toISOString());
    assert.equal(restored.periodStart.toISOString(), start.toISOString());
    assert.equal(restored.periodEnd.toISOString(), end.toISOString());
});

async function setup() {
    const repos = createMemoryRepositories();
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: randomUUID() });
    await repos.groupRepository.save(group);
    const join = async (role: GroupRole): Promise<AuthenticatedContext> => {
        const ownerUserId = randomUUID();
        await repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: group.id, userId: ownerUserId, role }),
        );
        return { ownerUserId, role: UserRole.MEMBER };
    };
    const admin = await join(GroupRole.GROUP_ADMIN);
    const member = await join(GroupRole.MEMBER);
    const reader = await join(GroupRole.READER);
    const outsider: AuthenticatedContext = { ownerUserId: randomUUID(), role: UserRole.MEMBER };
    const category = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items[0];
    const create = new CreateBudget(
        repos.groupRepository,
        repos.groupMembershipRepository,
        categoryResolver(repos),
        repos.budgetRepository,
        repos.unitOfWork,
    );
    const list = new ListBudgets(repos.groupRepository, repos.groupMembershipRepository, repos.budgetRepository);
    const input = (context: AuthenticatedContext, overrides: Partial<Parameters<CreateBudget["execute"]>[0]> = {}) => ({
        context,
        groupId: group.id,
        categoryId: category.id,
        limitAmountInCents: 10_000,
        periodStart: start,
        periodEnd: end,
        ...overrides,
    });
    return { repos, group, admin, member, reader, outsider, category, create, list, input };
}

void test("R3: CreateBudget crea el presupuesto con el usuario autenticado como autor", async () => {
    const { repos, group, admin, category, create, input } = await setup();
    const budget = await create.execute(input(admin));
    assert.deepEqual(
        [budget.groupId, budget.categoryId, budget.createdBy, budget.limitAmount.amountInCents],
        [group.id, category.id, admin.ownerUserId, 10_000],
    );
    assert.equal((await repos.budgetRepository.findById(budget.id))?.id, budget.id);
});

void test("R3: autorización en el hogar, categoría, periodo y solape producen el error de dominio esperado", async () => {
    const { repos, group, admin, member, reader, outsider, category, create, input } = await setup();
    await assert.rejects(create.execute(input(member)), ForbiddenError);
    await assert.rejects(create.execute(input(reader)), ForbiddenError);
    await assert.rejects(create.execute(input(outsider)), ForbiddenError);
    await assert.rejects(create.execute(input(admin, { groupId: randomUUID() })), ForbiddenError);
    const globalAdmin: AuthenticatedContext = { ownerUserId: randomUUID(), role: UserRole.SYSTEM_ADMIN };
    await assert.rejects(create.execute(input(globalAdmin, { groupId: randomUUID() })), ForbiddenError);
    await assert.rejects(create.execute(input(admin, { categoryId: randomUUID() })), UnprocessableEntityError);
    await assert.rejects(create.execute(input(admin, { categoryId: "no-uuid" })), UnprocessableEntityError);
    await assert.rejects(create.execute(input(admin, { periodEnd: start })), UnprocessableEntityError);
    const tooLong = new Date(start.getTime() + 367 * 24 * 60 * 60 * 1000);
    await assert.rejects(create.execute(input(admin, { periodEnd: tooLong })), UnprocessableEntityError);
    const maxLong = new Date(start.getTime() + 366 * 24 * 60 * 60 * 1000);
    await create.execute(input(admin, { periodEnd: maxLong }));
    assert.equal(
        (await repos.budgetRepository.search({ groupId: group.id, categoryId: category.id, page: 1, limit: 1 })).total,
        1,
    );
    await assert.rejects(create.execute(input(admin)), BusinessConflictError);
});

void test("R3: periodos adyacentes, y otra categoría no se consideran solape", async () => {
    const { repos, group, admin, category, create, input } = await setup();
    await create.execute(input(admin));
    await create.execute(input(admin, { periodStart: end, periodEnd: new Date("2026-05-01T06:00:00.000Z") }));
    const other = (await repos.expenseCategoryRepository.list({ page: 1, limit: 2 })).items.find(
        (item) => item.id !== category.id,
    );
    assert.ok(other);
    await create.execute(input(admin, { categoryId: other.id }));
    const { total } = await repos.budgetRepository.search({ groupId: group.id, page: 1, limit: 10 });
    assert.equal(total, 3);
});

void test("R5: dos altas simultáneas del mismo periodo producen exactamente un éxito y un conflicto", async () => {
    const { repos, group, admin, create, input } = await setup();
    const results = await Promise.allSettled([create.execute(input(admin)), create.execute(input(admin))]);
    assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const rejected = results.find((result) => result.status === "rejected");
    assert.ok(rejected && rejected.reason instanceof BusinessConflictError);
    assert.equal((await repos.budgetRepository.search({ groupId: group.id, page: 1, limit: 10 })).total, 1);
});

void test("R4: ListBudgets deja leer a cualquier rol del hogar y rechaza a ajenos; el mes filtra por solape", async () => {
    const { group, admin, member, reader, outsider, create, list, input } = await setup();
    await create.execute(input(admin));
    for (const who of [admin, member, reader]) {
        const page = await list.execute({ context: who, groupId: group.id, query: { page: 1, limit: 10 } });
        assert.equal(page.total, 1);
    }
    await assert.rejects(
        list.execute({ context: outsider, groupId: group.id, query: { page: 1, limit: 10 } }),
        ForbiddenError,
    );
    const inMarch = await list.execute({
        context: reader,
        groupId: group.id,
        month: { year: 2026, month: 3 },
        query: { page: 1, limit: 10 },
    });
    const inApril = await list.execute({
        context: reader,
        groupId: group.id,
        month: { year: 2026, month: 4 },
        query: { page: 1, limit: 10 },
    });
    assert.deepEqual([inMarch.total, inApril.total], [1, 0]);
});

void test("N101 R13: quitar una categoría con presupuestos vigentes se rechaza y dice cuántos hay", async () => {
    const { repos, group, admin, category, create, input } = await setup();
    await create.execute(input(admin));
    const remove = new ArchiveScopedCategory(
        new HouseholdCategoryAccess(repos.groupRepository, repos.groupMembershipRepository, repos.budgetRepository),
        categoryResolver(repos),
        repos.ownCategoryRepository,
        repos.unitOfWork,
        () => start,
    );
    await assert.rejects(
        remove.execute({ context: admin, targetId: group.id, categoryId: category.id }),
        (error: unknown) =>
            error instanceof CategoryConflictError && error.reason === "category_in_use" && error.detail.count === 1,
    );
    assert.deepEqual(await repos.ownCategoryRepository.listByScope({ groupId: group.id }), []);
});
