import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource, QueryRunner } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import {
    ForeignKeyViolationError,
    PersistenceUnavailableError,
    SerializationFailureError,
} from "../../src/domain/errors.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { PostgresAccountRepository } from "../../src/infrastructure/postgres/postgres-account-repository.js";
import { PostgresMovementRepository } from "../../src/infrastructure/postgres/postgres-movement-repository.js";
import { PostgresUnitOfWork } from "../../src/infrastructure/postgres/postgres-unit-of-work.js";
import { TransactionContext } from "../../src/infrastructure/postgres/transaction-context.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

const POOL_MAX = 5;

let dataSource: DataSource;
let context: TransactionContext;
let accounts: PostgresAccountRepository;
let movements: PostgresMovementRepository;
let unitOfWork: PostgresUnitOfWork;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    await createPostgresBackend(dataSource);
    context = new TransactionContext(dataSource);
    accounts = new PostgresAccountRepository(context);
    movements = new PostgresMovementRepository(context);
    unitOfWork = new PostgresUnitOfWork(dataSource, context);
});

function newAccount(): Account {
    return Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Cuenta", type: AccountType.DEBIT });
}

function orphanMovement(): Movement {
    return Movement.create({
        id: randomUUID(),
        accountId: randomUUID(),
        type: MovementType.EXPENSE,
        amountInCents: 1,
        description: "huérfano",
    });
}

interface PoolStats {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
}

function poolStats(): PoolStats {
    return (dataSource.driver as unknown as { master: PoolStats }).master;
}

void test("al resolver confirma y devuelve el resultado", async () => {
    const account = newAccount();
    assert.equal(
        await unitOfWork.run(async () => {
            await accounts.save(account);
            return 42;
        }),
        42,
    );
    assert.ok(await accounts.findById(account.id));
});

void test("un fallo en la segunda escritura revierte la primera", async () => {
    const account = newAccount();
    await assert.rejects(
        unitOfWork.run(async () => {
            await accounts.save(account);
            await movements.save(orphanMovement());
        }),
        ForeignKeyViolationError,
    );
    assert.equal(await accounts.findById(account.id), null);
});

void test("el error original se relanza idéntico", async () => {
    const failure = new TypeError("programming error");
    await assert.rejects(
        unitOfWork.run(() => Promise.reject(failure)),
        (thrown) => thrown === failure,
    );
});

void test("las escrituras sin confirmar solo las ve la propia transacción", async () => {
    const account = newAccount();
    await unitOfWork.run(async () => {
        await accounts.save(account);
        assert.ok(await accounts.findById(account.id));
        const outside = await dataSource.query<unknown[]>("SELECT 1 FROM accounts WHERE id = $1", [account.id]);
        assert.deepEqual(outside, []);
    });
    const committed = await dataSource.query<unknown[]>("SELECT 1 FROM accounts WHERE id = $1", [account.id]);
    assert.equal(committed.length, 1);
});

void test("run anidado usa la misma conexión que la transacción externa", async () => {
    const pid = async (): Promise<number> => {
        const rows = await context.manager.query<{ pid: number }[]>("SELECT pg_backend_pid() AS pid");
        return rows[0].pid;
    };
    await unitOfWork.run(async () => {
        const outer = await pid();
        await unitOfWork.run(async () => {
            assert.equal(await pid(), outer);
        });
        assert.equal(await pid(), outer);
    });
});

void test("un error al confirmar se traduce, nada queda visible y la conexión se libera", async () => {
    const account = newAccount();
    const flaky = {
        createQueryRunner(): QueryRunner {
            const queryRunner = dataSource.createQueryRunner();
            queryRunner.commitTransaction = () =>
                Promise.reject(Object.assign(new Error("commit failed"), { code: "40001" }));
            return queryRunner;
        },
    } as unknown as DataSource;
    const flakyUnitOfWork = new PostgresUnitOfWork(flaky, context);

    await assert.rejects(
        flakyUnitOfWork.run(() => accounts.save(account)),
        SerializationFailureError,
    );
    assert.equal(await accounts.findById(account.id), null);
    assert.equal(poolStats().totalCount - poolStats().idleCount, 0);
});

void test("un fallo al abrir la transacción se traduce y libera el runner", async () => {
    let released = 0;
    const broken = {
        createQueryRunner: () => ({
            connect: () => Promise.reject(Object.assign(new Error("refused"), { code: "ECONNREFUSED" })),
            release: () => {
                released += 1;
                return Promise.resolve();
            },
        }),
    } as unknown as DataSource;
    await assert.rejects(
        new PostgresUnitOfWork(broken, context).run(() => Promise.resolve(1)),
        PersistenceUnavailableError,
    );
    assert.equal(released, 1);
});

void test("un fallo del rollback no oculta el error original", async () => {
    const failure = new Error("original");
    const flaky = {
        createQueryRunner(): QueryRunner {
            const queryRunner = dataSource.createQueryRunner();
            const realRollback = queryRunner.rollbackTransaction.bind(queryRunner);
            queryRunner.rollbackTransaction = async () => {
                await realRollback();
                throw new Error("rollback failed");
            };
            return queryRunner;
        },
    } as unknown as DataSource;
    await assert.rejects(
        new PostgresUnitOfWork(flaky, context).run(() => Promise.reject(failure)),
        (thrown) => thrown === failure,
    );
});

void test("tras operaciones fallidas el pool no pierde conexiones", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        await assert.rejects(unitOfWork.run(() => movements.save(orphanMovement())));
    }
    const stats = poolStats();
    assert.equal(stats.totalCount - stats.idleCount, 0);
    assert.equal(stats.waitingCount, 0);

    const pids = await Promise.all(
        Array.from({ length: POOL_MAX }, () =>
            dataSource.query<{ pid: number }[]>("SELECT pg_backend_pid() AS pid, pg_sleep(0.05)"),
        ),
    );
    assert.equal(pids.length, POOL_MAX);
});

void test("un fallo de clave foránea en una participación revierte el grupo y el gasto escritos antes", async () => {
    const repos = createPostgresRepositories(dataSource);
    const group = Group.create({ id: randomUUID(), name: "Efímero", createdBy: DEMO_USER_ID });
    const expense = Expense.create({
        id: randomUUID(),
        groupId: group.id,
        folio: testFolio(),
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "Gasto",
        amountInCents: 100,
    });
    const orphan = ExpenseParticipation.create({
        id: randomUUID(),
        expenseId: expense.id,
        userId: randomUUID(),
        amountInCents: 100,
    });
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.groupRepository.save(group);
            await repos.expenseRepository.save(expense);
            await repos.expenseParticipationRepository.save(orphan);
        }),
        ForeignKeyViolationError,
    );
    assert.equal(await repos.groupRepository.findById(group.id, { includeDeleted: true }), null);
    assert.equal(await repos.expenseRepository.findById(expense.id, { includeDeleted: true }), null);
    assert.ok(await repos.groupRepository.findById(DEMO_GROUP_ID));
});

void test("el borrado físico de un usuario sin dependientes dentro de una transacción se revierte con ella", async () => {
    const repos = createPostgresRepositories(dataSource);
    const loneUser = User.create({ id: randomUUID(), email: "lone@example.test", passwordHash: "x", name: "Lone" });
    await repos.userRepository.save(loneUser);
    const failure = new Error("undo");
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.userRepository.delete(loneUser.id);
            assert.equal(await repos.userRepository.findById(loneUser.id), null);
            throw failure;
        }),
        (thrown) => thrown === failure,
    );
    assert.ok(await repos.userRepository.findById(loneUser.id));
});
