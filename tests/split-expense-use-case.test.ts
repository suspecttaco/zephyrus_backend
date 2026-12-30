import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { CreateExpense } from "../src/application/use-cases/create-expense.js";
import { CreateExpenseForGroup } from "../src/application/use-cases/expenses/create-expense-for-group.js";
import { SplitExpense } from "../src/application/use-cases/expenses/split-expense.js";
import type { UnitOfWork } from "../src/application/unit-of-work.js";
import { UserRole } from "../src/domain/enums.js";
import { ExpenseSplitMismatchError, ForbiddenError, UnprocessableEntityError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { counting } from "./support/counting-repositories.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { categoryResolver } from "./support/category-resolver.js";

const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({ ownerUserId, role });
const OUTSIDER_ID = "33333333-3333-4333-8333-333333333333";

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    let runs = 0;
    const unitOfWork: UnitOfWork = {
        run: (operation) => {
            runs += 1;
            return repos.unitOfWork.run(operation);
        },
    };
    const expenses = counting(repos.expenseRepository);
    const participations = counting(repos.expenseParticipationRepository);
    const balances = counting(repos.crossBalanceRepository);
    const create = new CreateExpenseForGroup(
        repos.groupRepository,
        repos.groupMembershipRepository,
        categoryResolver(repos),
        new CreateExpense(expenses.repo, participations.repo, new CrossBalanceLedger(balances.repo), unitOfWork),
        unitOfWork,
    );
    return { repos, create, split: new SplitExpense(create), runs: () => runs, expenses, participations, balances };
}

const base = {
    groupId: DEMO_GROUP_ID,
    categoryId: FIXTURE_CATEGORY_ID,
    description: "Cena",
    amountInCents: 100,
};

void test("R6: SplitExpense crea lo mismo que CreateExpenseForGroup con el split calculado", async () => {
    const a = await setup();
    const b = await setup();
    const date = new Date("2026-05-01T10:00:00.000Z");
    const viaSplit = await a.split.execute({
        ...base,
        date,
        context: ctx(DEMO_USER_ID),
        split: { type: "equal", participants: [{ userId: DEMO_USER_ID }, { userId: OTHER_USER_ID }] },
    });
    const viaCreate = await b.create.execute({
        ...base,
        date,
        context: ctx(DEMO_USER_ID),
        split: [
            { userId: DEMO_USER_ID, amountInCents: 50 },
            { userId: OTHER_USER_ID, amountInCents: 50 },
        ],
    });
    const shape = (result: typeof viaSplit) =>
        result.participations.map((p) => `${p.userId}:${String(p.amount.amountInCents)}`);
    assert.deepEqual(shape(viaSplit), shape(viaCreate));
    assert.equal(viaSplit.expense.amount.amountInCents, viaCreate.expense.amount.amountInCents);
    assert.deepEqual(
        (await a.repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).map((row) => row.amount.amountInCents),
        (await b.repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).map((row) => row.amount.amountInCents),
    );
});

void test("R5: SplitExpense no abre transaccion propia ni escribe saldos por su cuenta", async () => {
    const { split, runs, balances } = await setup();
    await split.execute({
        ...base,
        context: ctx(DEMO_USER_ID),
        split: { type: "equal", participants: [{ userId: OTHER_USER_ID }] },
    });
    // Una de CreateExpenseForGroup y otra anidada de CreateExpense: las dos reutilizan la misma transaccion.
    assert.equal(runs(), 2);
    assert.equal(balances.calls.lockGroup, 1);
    assert.equal(balances.calls.applyDeltas, 1);
});

void test("R3: un no miembro con porcentajes invalidos recibe Forbidden, no 422", async () => {
    const { split, expenses, balances } = await setup();
    await assert.rejects(
        split.execute({
            ...base,
            context: ctx(OUTSIDER_ID),
            split: { type: "percentage", participants: [{ userId: OUTSIDER_ID, basisPoints: 1 }] },
        }),
        ForbiddenError,
    );
    assert.equal(expenses.calls.save, undefined);
    assert.equal(balances.calls.lockGroup, undefined);
});

void test("R3: un miembro con porcentajes invalidos recibe 422 y no escribe nada", async () => {
    const { split, repos, expenses, balances } = await setup();
    await assert.rejects(
        split.execute({
            ...base,
            context: ctx(DEMO_USER_ID),
            split: {
                type: "percentage",
                participants: [
                    { userId: DEMO_USER_ID, basisPoints: 5000 },
                    { userId: OTHER_USER_ID, basisPoints: 4000 },
                ],
            },
        }),
        ExpenseSplitMismatchError,
    );
    assert.equal(expenses.calls.save, undefined);
    assert.equal(balances.calls.lockGroup, undefined);
    assert.deepEqual(await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID), []);
});

void test("R4: paidBy ajeno sin permiso de gestion es Forbidden antes de calcular", async () => {
    const { split } = await setup();
    await assert.rejects(
        split.execute({
            ...base,
            context: ctx(OTHER_USER_ID),
            paidBy: DEMO_USER_ID,
            split: { type: "percentage", participants: [{ userId: OTHER_USER_ID, basisPoints: 1 }] },
        }),
        ForbiddenError,
    );
});

void test("R3: participante que no es miembro es 422", async () => {
    const { split } = await setup();
    await assert.rejects(
        split.execute({
            ...base,
            context: ctx(DEMO_USER_ID),
            split: { type: "equal", participants: [{ userId: OUTSIDER_ID }] },
        }),
        UnprocessableEntityError,
    );
});

void test("R3: con un arreglo se conserva el orden de errores previo (miembro ajeno y suma mala es 422 de dominio tras autorizar)", async () => {
    const { create } = await setup();
    await assert.rejects(
        create.execute({
            ...base,
            context: ctx(OUTSIDER_ID),
            split: [{ userId: OUTSIDER_ID, amountInCents: 1 }],
        }),
        ForbiddenError,
    );
    await assert.rejects(
        create.execute({
            ...base,
            context: ctx(DEMO_USER_ID),
            categoryId: "99999999-9999-4999-8999-999999999999",
            split: [{ userId: OUTSIDER_ID, amountInCents: 100 }],
        }),
        /category/,
    );
});
