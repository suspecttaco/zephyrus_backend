import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { SettleDebt } from "../../src/application/use-cases/settlements/settle-debt.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { SettlementStatus, UserRole } from "../../src/domain/enums.js";
import { BusinessConflictError } from "../../src/domain/errors.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const PAYER: AuthenticatedContext = { ownerUserId: OTHER_USER_ID, role: UserRole.MEMBER };
const BLOCK_TIMEOUT_MS = 5000;

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let ledger: CrossBalanceLedger;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    repos = (await createPostgresBackend(dataSource)).repos as typeof repos;
    ledger = new CrossBalanceLedger(repos.crossBalanceRepository);
});

const settleWith = (settlements = repos.settlementRepository) =>
    new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        settlements,
        repos.settlementHistoryRepository,
        ledger,
        repos.unitOfWork,
    );

const pay = (cents: number, settle = settleWith()) =>
    settle.execute({
        context: PAYER,
        groupId: DEMO_GROUP_ID,
        fromUserId: OTHER_USER_ID,
        toUserId: DEMO_USER_ID,
        amountInCents: cents,
    });

// OTHER debe `cents` a DEMO; en la fila firmada DEMO ordena antes, por eso el saldo almacenado es negativo.
const owe = (cents: number) =>
    repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(cents)),
    ]);

async function stored(): Promise<number[]> {
    const rows = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    return rows.map((row) => row.amount.amountInCents);
}

async function settlementCount(): Promise<number> {
    return (await repos.settlementRepository.search({ page: 1, limit: 50, groupId: DEMO_GROUP_ID })).total;
}

const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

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

// Todas las operaciones arrancan a la vez: esperan en lockGroup mientras alguien tiene el hogar.
async function whileGroupHeld(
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
        await repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID);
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

const fulfilled = (results: PromiseSettledResult<unknown>[]) =>
    results.filter((result) => result.status === "fulfilled").length;

void test("R7: dos pagos concurrentes de 100 sobre 100 dan un 409, saldo 0 y una sola liquidacion", async () => {
    await owe(100);
    const results = await whileGroupHeld(2, () => [pay(100), pay(100)]);
    assert.equal(fulfilled(results), 1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof BusinessConflictError);
    assert.deepEqual(await stored(), [0]);
    assert.equal(await settlementCount(), 1);
});

void test("R7: varios pagos concurrentes que exceden la deuda aceptan solo los que caben", async () => {
    await owe(100);
    const results = await whileGroupHeld(3, () => Array.from({ length: 3 }, () => pay(40)));
    assert.equal(fulfilled(results), 2);
    assert.deepEqual(await stored(), [-20]);
    assert.equal(await settlementCount(), 2);
});

void test("R7: dos pagos concurrentes de 40 sobre 100 se aplican ambos y dejan 20", async () => {
    await owe(100);
    const results = await whileGroupHeld(2, () => [pay(40), pay(40)]);
    assert.equal(fulfilled(results), 2);
    assert.deepEqual(await stored(), [-20]);
});

void test("R7: saldar y un gasto del mismo hogar, concurrentes, no se interbloquean y suman exacto", async () => {
    await owe(100);
    const create = new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        ledger,
        repos.unitOfWork,
    );
    const results = await whileGroupHeld(2, () => [
        pay(30),
        create.execute({
            groupId: DEMO_GROUP_ID,
            paidBy: DEMO_USER_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            amountInCents: 100,
            description: "Compra",
            split: [
                { userId: DEMO_USER_ID, amountInCents: 50 },
                { userId: OTHER_USER_ID, amountInCents: 50 },
            ],
        }),
    ]);
    assert.equal(fulfilled(results), 2);
    assert.deepEqual(await stored(), [-120]);
});

void test("R8: si el guardado de la liquidacion falla tras el delta, el saldo y las liquidaciones quedan intactos", async () => {
    await owe(100);
    const boom = new Error("fallo inyectado tras el delta");
    const failing = new Proxy(repos.settlementRepository, {
        get(target, property) {
            if (property === "save") return () => Promise.reject(boom);
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
    });
    const failure = await pay(40, settleWith(failing)).catch((error: unknown) => error);
    assert.equal(failure, boom);
    assert.deepEqual(await stored(), [-100]);
    assert.equal(await settlementCount(), 0);
});

void test("R6/R12: el pago se guarda VERIFIED_SETTLED y el saldo baja en Postgres", async () => {
    await owe(100);
    const { settlement, remaining } = await pay(40);
    assert.equal(remaining.amountInCents, 60);
    assert.equal(settlement.status, SettlementStatus.VERIFIED_SETTLED);
    assert.deepEqual(await stored(), [-60]);
    const saved = await repos.settlementRepository.findById(settlement.id);
    assert.equal(saved?.status, SettlementStatus.VERIFIED_SETTLED);
    assert.equal(saved.paidAt?.getTime(), saved.verifiedAt?.getTime());
});
