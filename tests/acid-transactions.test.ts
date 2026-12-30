import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import type { UnitOfWork } from "../src/application/unit-of-work.js";
import { CreateExpense } from "../src/application/use-cases/create-expense.js";
import { DeleteExpense } from "../src/application/use-cases/expenses/delete-expense.js";
import { UpdateExpense } from "../src/application/use-cases/expenses/update-expense.js";
import { CreateParticipation } from "../src/application/use-cases/participations/create-participation.js";
import { DeleteParticipation } from "../src/application/use-cases/participations/delete-participation.js";
import { UpdateParticipation } from "../src/application/use-cases/participations/update-participation.js";
import { UserRole } from "../src/domain/enums.js";
import {
    NotFoundError,
    SerializationFailureError,
    TransactionRetriesExhaustedError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import type { ICrossBalanceRepository } from "../src/domain/repositories/cross-balance-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { MemoryUnitOfWork } from "../src/infrastructure/memory/memory-unit-of-work.js";
import { PostgresUnitOfWork } from "../src/infrastructure/postgres/postgres-unit-of-work.js";
import { TransactionContext } from "../src/infrastructure/postgres/transaction-context.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import { GroupRole } from "../src/domain/enums.js";
import { categoryResolver } from "./support/category-resolver.js";

const ADMIN: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.SYSTEM_ADMIN };

function conflict(sqlState: "40001" | "40P01" = "40001"): SerializationFailureError {
    return new SerializationFailureError("transaction conflict", { cause: { sqlState } });
}

function stubDataSource() {
    const counts = { begins: 0, commits: 0, rollbacks: 0, releases: 0, isolation: [] as (string | undefined)[] };
    const dataSource = {
        createQueryRunner() {
            const runner = {
                isTransactionActive: false,
                manager: {},
                connect: () => Promise.resolve(),
                startTransaction(level?: string) {
                    counts.begins += 1;
                    counts.isolation.push(level);
                    runner.isTransactionActive = true;
                    return Promise.resolve();
                },
                commitTransaction() {
                    counts.commits += 1;
                    runner.isTransactionActive = false;
                    return Promise.resolve();
                },
                rollbackTransaction() {
                    counts.rollbacks += 1;
                    runner.isTransactionActive = false;
                    return Promise.resolve();
                },
                release() {
                    counts.releases += 1;
                    return Promise.resolve();
                },
            };
            return runner;
        },
    } as unknown as DataSource;
    return { dataSource, counts };
}

function retryingUnitOfWork(options: { maxAttempts?: number; random?: () => number } = {}) {
    const { dataSource, counts } = stubDataSource();
    const sleeps: number[] = [];
    const unitOfWork = new PostgresUnitOfWork(dataSource, new TransactionContext(dataSource), {
        ...options,
        sleep: (ms) => {
            sleeps.push(ms);
            return Promise.resolve();
        },
    });
    return { unitOfWork, counts, sleeps };
}

void test("R4: la transaccion se abre en READ COMMITTED por defecto", async () => {
    const { unitOfWork, counts } = retryingUnitOfWork();
    await unitOfWork.run(() => Promise.resolve());
    assert.deepEqual(counts.isolation, ["READ COMMITTED"]);
});

void test("R5: un fallo 40001 se reintenta y la operacion tiene exito en el 2.o intento", async () => {
    const { unitOfWork, counts } = retryingUnitOfWork();
    let calls = 0;
    const result = await unitOfWork.run(() => {
        calls += 1;
        if (calls === 1) throw conflict();
        return Promise.resolve("listo");
    });
    assert.equal(result, "listo");
    assert.equal(calls, 2);
    assert.deepEqual([counts.begins, counts.rollbacks, counts.commits, counts.releases], [2, 1, 1, 2]);
});

void test("R5: dos fallos 40P01 seguidos tienen exito en el 3.er intento", async () => {
    const { unitOfWork } = retryingUnitOfWork();
    let calls = 0;
    const result = await unitOfWork.run(() => {
        calls += 1;
        if (calls < 3) throw conflict("40P01");
        return Promise.resolve(calls);
    });
    assert.equal(result, 3);
});

void test("R5: el retroceso es exponencial con jitter inyectable", async () => {
    const { unitOfWork, sleeps } = retryingUnitOfWork({ random: () => 0.5 });
    let calls = 0;
    await unitOfWork.run(() => {
        calls += 1;
        if (calls < 3) throw conflict();
        return Promise.resolve();
    });
    assert.deepEqual(sleeps, [15, 25]);
});

void test("R5: otros errores no se reintentan", async () => {
    const { unitOfWork, sleeps } = retryingUnitOfWork();
    let calls = 0;
    await assert.rejects(
        unitOfWork.run(() => {
            calls += 1;
            return Promise.reject(new Error("fallo de negocio"));
        }),
        /fallo de negocio/,
    );
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
});

void test("R5: una ejecucion anidada no reintenta; reintenta solo la transaccion externa", async () => {
    const { unitOfWork, counts, sleeps } = retryingUnitOfWork({ maxAttempts: 2 });
    let nested = 0;
    await assert.rejects(
        unitOfWork.run(() =>
            unitOfWork.run(() => {
                nested += 1;
                return Promise.reject(conflict());
            }),
        ),
        TransactionRetriesExhaustedError,
    );
    assert.equal(nested, 2);
    assert.equal(counts.begins, 2);
    assert.equal(sleeps.length, 1);
});

void test("R6: al agotar los intentos lanza TransactionRetriesExhaustedError con attempts y sqlState", async () => {
    const { unitOfWork, counts } = retryingUnitOfWork();
    let calls = 0;
    const failure = await unitOfWork
        .run(() => {
            calls += 1;
            return Promise.reject(conflict("40P01"));
        })
        .catch((error: unknown) => error);
    assert.ok(failure instanceof TransactionRetriesExhaustedError);
    assert.ok(failure instanceof SerializationFailureError);
    assert.equal(failure.attempts, 3);
    assert.equal(failure.sqlState, "40P01");
    assert.equal(calls, 3);
    assert.deepEqual([counts.commits, counts.rollbacks, counts.releases], [0, 3, 3]);
});

function failingBalances(inner: ICrossBalanceRepository, attempts: { count: number }): ICrossBalanceRepository {
    return {
        findByGroup: (groupId) => inner.findByGroup(groupId),
        lockGroup: (groupId) => inner.lockGroup(groupId),
        findPairsForUpdate: (groupId, pairs) => inner.findPairsForUpdate(groupId, pairs),
        applyDeltas: () => {
            attempts.count += 1;
            return Promise.reject(conflict());
        },
    };
}

void test("R6: HTTP devuelve 409 conflict sin detalles internos y deja el estado intacto al agotar reintentos", async () => {
    const attempts = { count: 0 };
    const { dataSource } = stubDataSource();
    const retrying = new PostgresUnitOfWork(dataSource, new TransactionContext(dataSource), {
        sleep: () => Promise.resolve(),
    });
    await withEntities(
        (app) => run(app, attempts),
        (repos) => ({
            crossBalanceRepository: failingBalances(repos.crossBalanceRepository, attempts),
            unitOfWork: { run: (operation) => retrying.run(() => repos.unitOfWork.run(operation)) },
        }),
    );

    async function run(app: Parameters<Parameters<typeof withEntities>[0]>[0], counter: { count: number }) {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        const reply = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "Compra",
            amountInCents: 300,
            split: [
                { userId: ana.user.id, amountInCents: 100 },
                { userId: beto.user.id, amountInCents: 200 },
            ],
        });
        assert.equal(reply.status, 409);
        assert.equal(errorCode(reply), "conflict");
        assert.doesNotMatch(JSON.stringify(reply.body), /attempts|sqlState|40001|transaction conflict/);
        assert.equal(counter.count, 3);
        const stored = await app.repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true });
        assert.equal(stored.total, 0);
        assert.deepEqual(await app.repos.crossBalanceRepository.findByGroup(group.id), []);
    }
});

interface Spied {
    events: string[];
    balances: ICrossBalanceRepository;
}

function spiedBalances(inner: ICrossBalanceRepository, onLock?: () => Promise<void>): Spied {
    const events: string[] = [];
    return {
        events,
        balances: {
            findByGroup: (groupId) => inner.findByGroup(groupId),
            findPairsForUpdate: (groupId, pairs) => inner.findPairsForUpdate(groupId, pairs),
            lockGroup: async (groupId) => {
                events.push("lock");
                await inner.lockGroup(groupId);
                await onLock?.();
            },
            applyDeltas: (groupId, deltas) => {
                events.push("apply");
                return inner.applyDeltas(groupId, deltas);
            },
        },
    };
}

async function seededRepos() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return repos;
}

const split = (first: number, second: number) => [
    { userId: DEMO_USER_ID, amountInCents: first },
    { userId: OTHER_USER_ID, amountInCents: second },
];
const expenseInput = () => ({
    groupId: DEMO_GROUP_ID,
    paidBy: DEMO_USER_ID,
    categoryId: FIXTURE_CATEGORY_ID,
    amountInCents: 1000,
    description: "Cena",
    split: split(400, 600),
});
const access = (repos: Awaited<ReturnType<typeof seededRepos>>) => ({
    groups: repos.groupRepository,
    memberships: repos.groupMembershipRepository,
    expenses: repos.expenseRepository,
    participations: repos.expenseParticipationRepository,
});

void test("R1: CreateExpense toma el bloqueo del grupo antes de escribir el gasto", async () => {
    const repos = await seededRepos();
    const events: string[] = [];
    const { balances } = spiedBalances(repos.crossBalanceRepository);
    const orderedBalances: ICrossBalanceRepository = {
        ...balances,
        lockGroup: (groupId) => {
            events.push("lock");
            return balances.lockGroup(groupId);
        },
    };
    const expenses = new Proxy(repos.expenseRepository, {
        get(target, property) {
            if (property === "save") {
                return (expense: never) => {
                    events.push("save");
                    return target.save(expense);
                };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
    });
    await new CreateExpense(
        expenses,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(orderedBalances),
        repos.unitOfWork,
    ).execute(expenseInput());
    assert.deepEqual(events, ["lock", "save"]);
});

void test("R1/R2: DeleteExpense bloquea antes de aplicar deltas y reintenta leer el gasto", async () => {
    const repos = await seededRepos();
    const { expense } = await new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    ).execute(expenseInput());
    const spied = spiedBalances(repos.crossBalanceRepository);
    await new DeleteExpense(
        access(repos),
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(spied.balances),
        repos.unitOfWork,
    ).execute({ context: ADMIN, expenseId: expense.id });
    assert.deepEqual(spied.events, ["lock", "apply"]);
    assert.deepEqual(
        await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID).then((rows) => rows[0].amount.amountInCents),
        0,
    );
});

void test("R2: si el gasto desaparece tras el bloqueo, borrar y editar responden 404 sin deltas", async () => {
    const repos = await seededRepos();
    const { expense } = await new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    ).execute(expenseInput());
    const spied = spiedBalances(repos.crossBalanceRepository, async () => {
        await repos.expenseRepository.softDelete(expense.id, new Date());
    });
    const ledger = new CrossBalanceLedger(spied.balances);

    await assert.rejects(
        new DeleteExpense(access(repos), repos.expenseParticipationRepository, ledger, repos.unitOfWork).execute({
            context: ADMIN,
            expenseId: expense.id,
        }),
        NotFoundError,
    );
    await assert.rejects(
        new UpdateExpense(
            access(repos),
            categoryResolver(repos),
            repos.expenseParticipationRepository,
            ledger,
            repos.unitOfWork,
        ).execute({ context: ADMIN, expenseId: expense.id, changes: { split: split(900, 100) } }),
        NotFoundError,
    );
    assert.deepEqual(spied.events, ["lock", "lock"]);
    const [row] = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.equal(row.amount.amountInCents, -600);
});

void test("R2: update/delete/create de participacion bloquean primero y no generan deltas si el gasto desaparece", async () => {
    const repos = await seededRepos();
    const { expense, participations } = await new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    ).execute({ ...expenseInput(), amountInCents: 700, split: split(400, 300) });
    const other = participations.find((share) => share.userId === OTHER_USER_ID);
    assert.ok(other);
    const spied = spiedBalances(repos.crossBalanceRepository, async () => {
        await repos.expenseRepository.softDelete(expense.id, new Date());
    });
    const ledger = new CrossBalanceLedger(spied.balances);
    const participationAccess = access(repos);

    await assert.rejects(
        new UpdateParticipation(participationAccess, ledger, repos.unitOfWork).execute({
            context: ADMIN,
            participationId: other.id,
            amountInCents: 350,
        }),
        NotFoundError,
    );
    await assert.rejects(
        new DeleteParticipation(participationAccess, ledger, repos.unitOfWork).execute({
            context: ADMIN,
            participationId: other.id,
        }),
        NotFoundError,
    );
    await assert.rejects(
        new CreateParticipation(participationAccess, ledger, repos.unitOfWork).execute({
            context: ADMIN,
            expenseId: expense.id,
            userId: randomUUID(),
            amountInCents: 1,
        }),
        UnprocessableEntityError,
    );
    assert.deepEqual(spied.events, ["lock", "lock", "lock"]);
    const [row] = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.equal(row.amount.amountInCents, -300);
});

void test("R7: N gastos concurrentes sobre el mismo par suman sin perdida en memoria", async () => {
    const repos = await seededRepos();
    const create = new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
    const inputs = Array.from({ length: 20 }, (_, index) => ({
        ...expenseInput(),
        amountInCents: 100,
        split: split(100 - (index + 1), index + 1),
    }));
    await Promise.all(inputs.map((input) => create.execute(input)));
    const [row] = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    const expected = -inputs.reduce((sum, input) => sum + input.split[1].amountInCents, 0);
    assert.equal(row.amount.amountInCents, expected);
});

void test("R7: un fallo de una transaccion no envenena la cola y no deja rastro", async () => {
    const repos = await seededRepos();
    let failNext = true;
    const balances: ICrossBalanceRepository = {
        findByGroup: (groupId) => repos.crossBalanceRepository.findByGroup(groupId),
        findPairsForUpdate: (groupId, pairs) => repos.crossBalanceRepository.findPairsForUpdate(groupId, pairs),
        lockGroup: () => repos.crossBalanceRepository.lockGroup(),
        applyDeltas: async (groupId, deltas) => {
            await repos.crossBalanceRepository.applyDeltas(groupId, deltas);
            if (failNext) {
                failNext = false;
                throw new Error("fallo inyectado");
            }
        },
    };
    const create = new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(balances),
        repos.unitOfWork,
    );
    const results = await Promise.allSettled([create.execute(expenseInput()), create.execute(expenseInput())]);
    assert.deepEqual(
        results.map((result) => result.status),
        ["rejected", "fulfilled"],
    );
    const [row] = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.equal(row.amount.amountInCents, -600);
    assert.equal((await repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true })).total, 1);
});

void test("R7: MemoryUnitOfWork ejecuta una transaccion a la vez", async () => {
    const uow: UnitOfWork = new MemoryUnitOfWork([]);
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const first = uow.run(async () => {
        order.push("a:start");
        await gate;
        order.push("a:end");
    });
    const second = uow.run(() => {
        order.push("b");
        return Promise.resolve();
    });
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["a:start", "a:end", "b"]);
});
