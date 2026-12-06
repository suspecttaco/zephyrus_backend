import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { ForeignKeyViolationError } from "../../src/domain/errors.js";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer } from "../../src/infrastructure/cache/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createMemoryRepositories } from "../helpers.js";
import { counting } from "../support/counting-repositories.js";
import { PAGE } from "../support/cache-harness.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function postgresLayer() {
    const { repos } = await createPostgresBackend(dataSource);
    const expenses = counting(repos.expenseRepository);
    const layer = createCacheLayer({
        persistence: { ...repos, expenseRepository: expenses.repo },
        config: loadCacheConfig({}),
        warn: () => undefined,
    });
    return { repos, expenses, layer };
}

const expense = (description: string, groupId = DEMO_GROUP_ID, amountInCents = 1000): Expense =>
    Expense.create({
        id: randomUUID(),
        groupId,
        folio: testFolio(),
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description,
        amountInCents,
    });

const descriptions = async (repo: IExpenseRepository, groupId = DEMO_GROUP_ID): Promise<string[]> =>
    (await repo.search({ ...PAGE, groupId, sortBy: "createdAt", order: "asc" })).items.map((item) => item.description);

void test("postgres: un caso de uso transaccional (gasto + participaciones) deja el listado fresco tras confirmar", async () => {
    const { repos, expenses, layer } = await postgresLayer();
    const repo = layer.repositories.expenseRepository;
    assert.equal((await repo.search({ ...PAGE, groupId: DEMO_GROUP_ID })).total, 0);
    assert.equal((await repo.search({ ...PAGE, groupId: DEMO_GROUP_ID })).total, 0);
    assert.equal(expenses.calls.search, 1);

    const create = new CreateExpense(
        repo,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        layer.unitOfWork,
    );
    await create.execute({
        groupId: DEMO_GROUP_ID,
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        amountInCents: 1000,
        description: "Cena",
        split: [{ userId: DEMO_USER_ID, amountInCents: 1000 }],
    });
    const page = await repo.search({ ...PAGE, groupId: DEMO_GROUP_ID });
    assert.equal(page.total, 1);
    assert.equal(page.items[0].description, "Cena");
    assert.equal(expenses.calls.search, 2);
});

void test("postgres: una transacción que falla (clave foránea) no deja datos no confirmados en la caché", async () => {
    const { repos, layer } = await postgresLayer();
    const repo = layer.repositories.expenseRepository;
    assert.equal((await repo.search({ ...PAGE, groupId: DEMO_GROUP_ID })).total, 0);
    const create = new CreateExpense(
        repo,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        layer.unitOfWork,
    );
    await assert.rejects(
        create.execute({
            groupId: DEMO_GROUP_ID,
            paidBy: DEMO_USER_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            amountInCents: 1000,
            description: "Cena",
            split: [
                { userId: DEMO_USER_ID, amountInCents: 500 },
                { userId: randomUUID(), amountInCents: 500 },
            ],
        }),
        ForeignKeyViolationError,
    );
    const cached = await repo.search({ ...PAGE, groupId: DEMO_GROUP_ID });
    const direct = await repos.expenseRepository.search({ ...PAGE, groupId: DEMO_GROUP_ID });
    assert.equal(cached.total, 0);
    assert.equal(direct.total, 0);
});

async function midTransaction(
    unitOfWork: UnitOfWork,
    write: () => Promise<void>,
    read: () => Promise<void>,
    outcome: "commit" | "rollback",
): Promise<void> {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let reached!: () => void;
    const midway = new Promise<void>((resolve) => {
        reached = resolve;
    });
    const transaction = unitOfWork
        .run(async () => {
            await write();
            reached();
            await gate;
            if (outcome === "rollback") throw new Error("rollback");
        })
        .catch(() => undefined);
    await midway;
    await read();
    release();
    await transaction;
}

void test("postgres: una lectura concurrente a mitad de la transacción no deja datos viejos tras confirmar ni nuevos tras revertir", async () => {
    for (const outcome of ["commit", "rollback"] as const) {
        const { layer } = await postgresLayer();
        const repo = layer.repositories.expenseRepository;
        await repo.save(expense("previo"));
        assert.deepEqual(await descriptions(repo), ["previo"]);
        await midTransaction(
            layer.unitOfWork,
            () => repo.save(expense("en transaccion")),
            async () => {
                assert.deepEqual(await descriptions(repo), ["previo"]);
            },
            outcome,
        );
        assert.deepEqual(await descriptions(repo), outcome === "commit" ? ["previo", "en transaccion"] : ["previo"]);
    }
});

void test("postgres: softDelete resuelve el hogar aunque este ya esté eliminado y el listado queda fresco", async () => {
    const { repos, layer } = await postgresLayer();
    const repo = layer.repositories.expenseRepository;
    const other = Group.create({ id: randomUUID(), name: "Otro", createdBy: DEMO_USER_ID });
    await repos.groupRepository.save(other);
    const victim = expense("borrar", other.id);
    await repo.save(victim);
    await repo.save(expense("queda", other.id));
    assert.equal((await repo.search({ ...PAGE, groupId: other.id })).total, 2);
    await repos.groupRepository.softDelete(other.id, new Date(Date.now() + 1000));
    assert.equal(await repo.softDelete(victim.id, new Date(Date.now() + 2000)), true);
    assert.deepEqual(await descriptions(repo, other.id), ["queda"]);
    assert.equal(await repo.softDelete(randomUUID(), new Date()), false);
});

void test("postgres: liquidaciones y catálogo reflejan escrituras y borrados", async () => {
    const { repos, layer } = await postgresLayer();
    const settlements = layer.repositories.settlementRepository;
    const categories = layer.repositories.expenseCategoryRepository;
    const make = () =>
        SettlementPayment.create({
            id: randomUUID(),
            groupId: DEMO_GROUP_ID,
            fromUserId: DEMO_USER_ID,
            toUserId: OTHER_USER_ID,
            amountInCents: 500,
        });
    assert.equal((await settlements.search({ ...PAGE, groupId: DEMO_GROUP_ID })).total, 0);
    const first = make();
    await settlements.save(first);
    assert.equal((await settlements.search({ ...PAGE, groupId: DEMO_GROUP_ID })).total, 1);
    assert.equal(await settlements.softDelete(first.id, new Date(Date.now() + 1000)), true);
    assert.equal((await settlements.search({ ...PAGE, groupId: DEMO_GROUP_ID })).total, 0);

    const before = (await categories.list(PAGE)).total;
    const created = ExpenseCategory.create({ id: randomUUID(), name: `Temporal ${randomUUID()}` });
    await categories.save(created);
    assert.equal((await categories.list(PAGE)).total, before + 1);
    await categories.delete(created.id);
    assert.equal((await categories.list(PAGE)).total, before);
    assert.equal((await repos.expenseCategoryRepository.list(PAGE)).total, before);
});

void test("postgres: paridad con memoria en la misma secuencia de operaciones", async () => {
    const postgres = (await postgresLayer()).layer;
    const memoryRepos = createMemoryRepositories();
    const memory = createCacheLayer({ persistence: memoryRepos, config: loadCacheConfig({}) });
    const sequence = async (repo: typeof postgres.repositories.expenseRepository): Promise<string[][]> => {
        const seen: string[][] = [];
        const take = async (): Promise<void> => {
            seen.push(await descriptions(repo));
        };
        await take();
        const a = expense("a");
        await repo.save(a);
        await take();
        await repo.save(expense("b"));
        await repo.save(expense("c"));
        await take();
        await repo.save(a.with({ description: "a2" }));
        await take();
        await repo.softDelete(a.id, new Date(Date.now() + 1000));
        await take();
        await take();
        return seen;
    };
    const fromPostgres = await sequence(postgres.repositories.expenseRepository);
    const fromMemory = await sequence(memory.repositories.expenseRepository);
    assert.deepEqual(fromPostgres, fromMemory);
    assert.deepEqual(fromPostgres[fromPostgres.length - 1], ["b", "c"]);
});
