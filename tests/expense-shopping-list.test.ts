import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import type { DomainEventDraft, DomainEventRecorder } from "../src/application/domain-event-recorder.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { CreateExpense } from "../src/application/use-cases/create-expense.js";
import { CreateExpenseForGroup } from "../src/application/use-cases/expenses/create-expense-for-group.js";
import { UpdateExpense } from "../src/application/use-cases/expenses/update-expense.js";
import { DeleteExpense } from "../src/application/use-cases/expenses/delete-expense.js";
import { expenseSnapshot } from "../src/application/event-snapshots.js";
import { ShoppingList } from "../src/domain/entities/shopping-list.js";
import { UserRole } from "../src/domain/enums.js";
import { NotFoundError, UnprocessableEntityError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { counting } from "./support/counting-repositories.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { categoryResolver } from "./support/category-resolver.js";

const ctx: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
const MISSING_LIST = "99999999-9999-4999-8999-999999999999";
const MESSAGE = "the shopping list does not exist";

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const events: DomainEventDraft[] = [];
    const recorder: DomainEventRecorder = {
        record: (draft) => {
            events.push(draft);
            return Promise.resolve(undefined as never);
        },
    };
    const expenses = counting(repos.expenseRepository);
    const participations = counting(repos.expenseParticipationRepository);
    const balances = counting(repos.crossBalanceRepository);
    const ledger = new CrossBalanceLedger(balances.repo);
    const create = new CreateExpenseForGroup(
        repos.groupRepository,
        repos.groupMembershipRepository,
        categoryResolver(repos),
        new CreateExpense(expenses.repo, participations.repo, ledger, repos.unitOfWork),
        repos.unitOfWork,
        recorder,
        repos.shoppingListRepository,
    );
    const access = {
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        expenses: expenses.repo,
        shoppingLists: repos.shoppingListRepository,
    };
    const update = new UpdateExpense(
        access,
        categoryResolver(repos),
        participations.repo,
        ledger,
        repos.unitOfWork,
        recorder,
    );
    const remove = new DeleteExpense(access, participations.repo, ledger, repos.unitOfWork, recorder);
    return { repos, create, update, remove, events, expenses, participations, balances };
}

async function listIn(
    repos: Awaited<ReturnType<typeof setup>>["repos"],
    groupId = DEMO_GROUP_ID,
    mutate?: (list: ShoppingList) => void,
): Promise<ShoppingList> {
    const list = ShoppingList.create({ id: randomUUID(), groupId, name: "Despensa", createdBy: DEMO_USER_ID });
    mutate?.(list);
    await repos.shoppingListRepository.save(list);
    return list;
}

const base = {
    context: ctx,
    groupId: DEMO_GROUP_ID,
    categoryId: FIXTURE_CATEGORY_ID,
    description: "Super",
    amountInCents: 900,
    split: [
        { userId: DEMO_USER_ID, amountInCents: 300 },
        { userId: OTHER_USER_ID, amountInCents: 600 },
    ],
};

const called = (calls: Record<string, number>, name: string): number => (Object.hasOwn(calls, name) ? calls[name] : 0);

function writes(env: Awaited<ReturnType<typeof setup>>): number[] {
    return [
        called(env.expenses.calls, "save"),
        called(env.participations.calls, "save"),
        called(env.balances.calls, "applyDeltas"),
        env.events.length,
    ];
}

void test("R8: creating an expense with a shopping list stores the link and reports it in the event", async () => {
    const env = await setup();
    const list = await listIn(env.repos);
    const { expense } = await env.create.execute({ ...base, shoppingListId: list.id.toUpperCase() });
    assert.equal(expense.shoppingListId, list.id);
    assert.equal((await env.repos.expenseRepository.findById(expense.id))?.shoppingListId, list.id);
    assert.equal(env.events.at(-1)?.after?.shoppingListId, list.id);
});

void test("R8: an expense without shoppingListId stays unlinked (null)", async () => {
    const env = await setup();
    const { expense } = await env.create.execute(base);
    assert.equal(expense.shoppingListId, null);
    assert.equal(env.events.at(-1)?.after?.shoppingListId, null);
});

void test("R18: missing, malformed or foreign lists get the same 422 and no writes on create", async () => {
    const env = await setup();
    const foreign = await listIn(env.repos, randomUUID());
    for (const shoppingListId of [MISSING_LIST, "not-a-uuid", foreign.id]) {
        await assert.rejects(
            env.create.execute({ ...base, shoppingListId }),
            (error: unknown) => error instanceof UnprocessableEntityError && error.message === MESSAGE,
        );
    }
    assert.deepEqual(writes(env), [0, 0, 0, 0]);
});

void test("R18: without a list repository the link cannot be verified and is rejected", async () => {
    const env = await setup();
    const bare = new CreateExpenseForGroup(
        env.repos.groupRepository,
        env.repos.groupMembershipRepository,
        categoryResolver(env.repos),
        new CreateExpense(
            env.repos.expenseRepository,
            env.repos.expenseParticipationRepository,
            new CrossBalanceLedger(env.repos.crossBalanceRepository),
            env.repos.unitOfWork,
        ),
        env.repos.unitOfWork,
    );
    await assert.rejects(bare.execute({ ...base, shoppingListId: MISSING_LIST }), UnprocessableEntityError);
});

void test("R18: a purchased or cancelled list still accepts an expense", async () => {
    const env = await setup();
    const purchased = await listIn(env.repos, DEMO_GROUP_ID, (list) => {
        list.close();
    });
    const cancelled = await listIn(env.repos, DEMO_GROUP_ID, (list) => {
        list.cancel();
    });
    for (const list of [purchased, cancelled]) {
        const { expense } = await env.create.execute({ ...base, shoppingListId: list.id });
        assert.equal(expense.shoppingListId, list.id);
    }
});

void test("R8, R19: update links, keeps the link when absent and unlinks with null, reporting it as changed", async () => {
    const env = await setup();
    const list = await listIn(env.repos);
    const { expense } = await env.create.execute(base);

    const linked = await env.update.execute({
        context: ctx,
        expenseId: expense.id,
        changes: { shoppingListId: list.id },
    });
    assert.equal(linked.expense.shoppingListId, list.id);
    assert.deepEqual(env.events.at(-1)?.payload, { changed: ["shoppingListId"] });
    assert.equal(env.events.at(-1)?.before?.shoppingListId, null);
    assert.equal(env.events.at(-1)?.after?.shoppingListId, list.id);

    const untouched = await env.update.execute({
        context: ctx,
        expenseId: expense.id,
        changes: { description: "Otra" },
    });
    assert.equal(untouched.expense.shoppingListId, list.id);
    assert.deepEqual(env.events.at(-1)?.payload, { changed: ["description"] });

    const unlinked = await env.update.execute({
        context: ctx,
        expenseId: expense.id,
        changes: { shoppingListId: null },
    });
    assert.equal(unlinked.expense.shoppingListId, null);
    assert.equal((await env.repos.expenseRepository.findById(expense.id))?.shoppingListId, null);
});

void test("R8: changing the link touches neither balances nor participations", async () => {
    const env = await setup();
    const list = await listIn(env.repos);
    const { expense } = await env.create.execute(base);
    const balancesBefore = env.balances.calls.applyDeltas;
    const participationsBefore = env.participations.calls.save;
    await env.update.execute({ context: ctx, expenseId: expense.id, changes: { shoppingListId: list.id } });
    assert.equal(env.balances.calls.applyDeltas, balancesBefore);
    assert.equal(env.participations.calls.save, participationsBefore);
    assert.equal(called(env.participations.calls, "softDeleteByExpense"), 0);
    const rows = await env.repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.deepEqual(
        rows.map((row) => row.amount.amountInCents),
        [-600],
    );
});

void test("R18: update with a missing, malformed or foreign list is 422 and writes nothing", async () => {
    const env = await setup();
    const foreign = await listIn(env.repos, randomUUID());
    const { expense } = await env.create.execute(base);
    const before = writes(env);
    for (const shoppingListId of [MISSING_LIST, "not-a-uuid", foreign.id]) {
        await assert.rejects(
            env.update.execute({ context: ctx, expenseId: expense.id, changes: { shoppingListId } }),
            (error: unknown) => error instanceof UnprocessableEntityError && error.message === MESSAGE,
        );
    }
    assert.deepEqual(writes(env), before);
    assert.equal((await env.repos.expenseRepository.findById(expense.id))?.shoppingListId, null);
});

void test("R18: linking a deleted expense is 404 like any other change", async () => {
    const env = await setup();
    const list = await listIn(env.repos);
    const { expense } = await env.create.execute(base);
    await env.remove.execute({ context: ctx, expenseId: expense.id });
    await assert.rejects(
        env.update.execute({ context: ctx, expenseId: expense.id, changes: { shoppingListId: list.id } }),
        NotFoundError,
    );
});

void test("R19: expenseSnapshot exposes shoppingListId", async () => {
    const env = await setup();
    const list = await listIn(env.repos);
    const { expense } = await env.create.execute({ ...base, shoppingListId: list.id });
    assert.equal(expenseSnapshot(expense).shoppingListId, list.id);
});
