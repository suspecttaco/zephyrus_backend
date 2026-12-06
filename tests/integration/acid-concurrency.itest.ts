import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { DeleteExpense } from "../../src/application/use-cases/expenses/delete-expense.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { NotFoundError } from "../../src/domain/errors.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

const ADMIN: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.HOUSEHOLD_ADMIN };
const BLOCK_TIMEOUT_MS = 5000;

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let create: CreateExpense;
let remove: DeleteExpense;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    repos = (await createPostgresBackend(dataSource)).repos as typeof repos;
    const ledger = new CrossBalanceLedger(repos.crossBalanceRepository);
    create = new CreateExpense(repos.expenseRepository, repos.expenseParticipationRepository, ledger, repos.unitOfWork);
    remove = new DeleteExpense(
        {
            groups: repos.groupRepository,
            memberships: repos.groupMembershipRepository,
            expenses: repos.expenseRepository,
        },
        repos.expenseParticipationRepository,
        ledger,
        repos.unitOfWork,
    );
});

const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

// Espera una condicion observable en el servidor (sesiones bloqueadas por un candado), no un tiempo fijo.
async function waitForBlocked(sessions: number): Promise<void> {
    const deadline = Date.now() + BLOCK_TIMEOUT_MS;
    for (;;) {
        const rows = await dataSource.query<{ total: string }[]>(
            `SELECT count(*) AS total FROM pg_stat_activity
             WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`,
        );
        if (Number(rows[0].total) >= sessions) return;
        assert.ok(Date.now() < deadline, "timed out waiting for blocked sessions");
        await sleep(5);
    }
}

async function whileGroupHeld(
    groupId: string,
    waiters: number,
    launch: () => Promise<unknown>[],
): Promise<PromiseSettledResult<unknown>[]> {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const holder = repos.unitOfWork.run(async () => {
        await repos.crossBalanceRepository.lockGroup(groupId);
        locked();
        await gate;
    });
    await hasLock;
    const pending = Promise.allSettled(launch());
    await waitForBlocked(waiters);
    release();
    await holder;
    return pending;
}

function expense(paidBy: string, otherShare: number, groupId = DEMO_GROUP_ID) {
    const [demoShare, other] = [1000 - otherShare, otherShare];
    const payerIsDemo = paidBy === DEMO_USER_ID;
    return create.execute({
        groupId,
        paidBy,
        categoryId: FIXTURE_CATEGORY_ID,
        amountInCents: 1000,
        description: "Compra",
        split: payerIsDemo
            ? [
                  { userId: DEMO_USER_ID, amountInCents: demoShare },
                  { userId: OTHER_USER_ID, amountInCents: other },
              ]
            : [
                  { userId: OTHER_USER_ID, amountInCents: other },
                  { userId: DEMO_USER_ID, amountInCents: demoShare },
              ],
    });
}

async function pairBalance(groupId = DEMO_GROUP_ID): Promise<number[]> {
    const rows = await repos.crossBalanceRepository.findByGroup(groupId);
    return rows.map((row) => row.amount.amountInCents);
}

function assertAllFulfilled(results: PromiseSettledResult<unknown>[]): void {
    assert.deepEqual(
        results.filter((result) => result.status === "rejected").map((result) => String(result.reason)),
        [],
    );
}

void test("R8a: tres gastos concurrentes sobre el mismo par suman exactamente", async () => {
    const results = await whileGroupHeld(DEMO_GROUP_ID, 3, () => [
        expense(DEMO_USER_ID, 100),
        expense(DEMO_USER_ID, 200),
        expense(DEMO_USER_ID, 300),
    ]);
    assertAllFulfilled(results);
    assert.deepEqual(await pairBalance(), [-600]);
});

void test("R8b: gastos con pagador invertido comparten par ordenado y suman exactamente", async () => {
    const results = await whileGroupHeld(DEMO_GROUP_ID, 3, () => [
        expense(DEMO_USER_ID, 100),
        expense(DEMO_USER_ID, 150),
        expense(OTHER_USER_ID, 600),
    ]);
    assertAllFulfilled(results);
    assert.deepEqual(await pairBalance(), [150]);
});

void test("R8c/R2: un gasto nuevo y el borrado de otro, concurrentes, dejan el saldo exacto", async () => {
    const seeded = await expense(DEMO_USER_ID, 500);
    assert.deepEqual(await pairBalance(), [-500]);
    const results = await whileGroupHeld(DEMO_GROUP_ID, 2, () => [
        expense(OTHER_USER_ID, 200),
        remove.execute({ context: ADMIN, expenseId: seeded.expense.id }),
    ]);
    assertAllFulfilled(results);
    assert.deepEqual(await pairBalance(), [800]);
    assert.equal(
        (await repos.expenseRepository.findById(seeded.expense.id, { includeDeleted: true }))?.isDeleted(),
        true,
    );
});

void test("R2: dos DELETE simultaneos del mismo gasto: uno procede, otro 404 y el saldo se revierte una vez", async () => {
    const seeded = await expense(DEMO_USER_ID, 500);
    const results = await whileGroupHeld(DEMO_GROUP_ID, 2, () => [
        remove.execute({ context: ADMIN, expenseId: seeded.expense.id }),
        remove.execute({ context: ADMIN, expenseId: seeded.expense.id }),
    ]);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof NotFoundError);
    assert.deepEqual(await pairBalance(), [0]);
});

void test("R1: la segunda operacion del mismo grupo espera a que la primera confirme", async () => {
    let settled = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const first = repos.unitOfWork.run(async () => {
        await repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID);
        locked();
        await gate;
    });
    await hasLock;
    const second = expense(DEMO_USER_ID, 100).then(() => {
        settled = true;
    });
    await waitForBlocked(1);
    assert.equal(settled, false);
    release();
    await Promise.all([first, second]);
    assert.equal(settled, true);
    assert.deepEqual(await pairBalance(), [-100]);
});

void test("R1: operaciones de grupos distintos no se bloquean entre si", async () => {
    const other = Group.create({ id: randomUUID(), name: "Otro", createdBy: DEMO_USER_ID });
    await repos.groupRepository.save(other);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const holder = repos.unitOfWork.run(async () => {
        await repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID);
        locked();
        await gate;
    });
    await hasLock;
    try {
        await expense(DEMO_USER_ID, 100, other.id);
        assert.deepEqual(await pairBalance(other.id), [-100]);
    } finally {
        release();
        await holder;
    }
});

void test("R3: una segunda transaccion que pide el mismo par con FOR UPDATE espera a la primera", async () => {
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(10)),
    ]);
    const pair = { userAId: DEMO_USER_ID, userBId: OTHER_USER_ID };
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const first = repos.unitOfWork.run(async () => {
        await repos.crossBalanceRepository.findPairsForUpdate(DEMO_GROUP_ID, [pair]);
        locked();
        await gate;
        order.push("first-commit");
    });
    await hasLock;
    const second = repos.unitOfWork.run(async () => {
        const rows = await repos.crossBalanceRepository.findPairsForUpdate(DEMO_GROUP_ID, [pair]);
        order.push(`second-${String(rows.length)}`);
    });
    await waitForBlocked(1);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["first-commit", "second-1"]);
});

void test("R9: un fallo tras tomar el bloqueo revierte, libera y deja pasar a la transaccion en espera", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const doomed = Expense.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "Fallida",
        amountInCents: 999,
    });
    const failing = repos.unitOfWork.run(async () => {
        await repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID);
        await repos.expenseRepository.save(doomed);
        locked();
        await gate;
        throw new Error("fallo inyectado tras el bloqueo");
    });
    const failed = assert.rejects(failing, /fallo inyectado tras el bloqueo/);
    await hasLock;
    const waiting = expense(DEMO_USER_ID, 100);
    await waitForBlocked(1);
    release();
    await failed;
    await waiting;
    assert.equal(await repos.expenseRepository.findById(doomed.id), null);
    assert.deepEqual(await pairBalance(), [-100]);
    assert.equal((await repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true })).total, 1);
});

void test("R5/R8d: un deadlock provocado en orden inverso recibe 40P01, se reintenta y ambas terminan", async () => {
    const third = randomUUID();
    await repos.userRepository.save(
        User.create({ id: third, email: "tercero@example.test", passwordHash: "x", name: "Tercero" }),
    );
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(10)),
        pairOf(third, DEMO_USER_ID, Money.fromCents(20)),
    ]);
    const [firstRow, secondRow] = [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.zero()),
        pairOf(third, DEMO_USER_ID, Money.zero()),
    ].map(({ userAId, userBId }) => ({ userAId, userBId }));

    const attempts = { one: 0, two: 0 };
    let ready1!: () => void;
    let ready2!: () => void;
    const holds1 = new Promise<void>((resolve) => {
        ready1 = resolve;
    });
    const holds2 = new Promise<void>((resolve) => {
        ready2 = resolve;
    });
    const lock = (pair: typeof firstRow) => repos.crossBalanceRepository.findPairsForUpdate(DEMO_GROUP_ID, [pair]);

    const tx1 = repos.unitOfWork.run(async () => {
        attempts.one += 1;
        const firstAttempt = attempts.one === 1;
        await lock(firstRow);
        if (firstAttempt) {
            ready1();
            await holds2;
        }
        await lock(secondRow);
    });
    const tx2 = repos.unitOfWork.run(async () => {
        attempts.two += 1;
        const firstAttempt = attempts.two === 1;
        await lock(secondRow);
        if (firstAttempt) {
            ready2();
            await holds1;
        }
        await lock(firstRow);
    });
    await Promise.all([tx1, tx2]);

    assert.equal(attempts.one + attempts.two, 3);
    assert.equal(Math.max(attempts.one, attempts.two), 2);
    assert.equal((await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).length, 2);
});
