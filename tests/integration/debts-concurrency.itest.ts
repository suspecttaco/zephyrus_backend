import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { CreateExpenseForGroup } from "../../src/application/use-cases/expenses/create-expense-for-group.js";
import { SplitExpense } from "../../src/application/use-cases/expenses/split-expense.js";
import type { SplitExpenseInput } from "../../src/application/use-cases/expenses/split-expense.js";
import { GetGroupDebts } from "../../src/application/use-cases/groups/get-group-debts.js";
import { GetGroupNetBalances } from "../../src/application/use-cases/groups/get-group-net-balances.js";
import { SettleDebt } from "../../src/application/use-cases/settlements/settle-debt.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { SerializationFailureError } from "../../src/domain/errors.js";
import type { ICrossBalanceRepository } from "../../src/domain/repositories/cross-balance-repository.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import type { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import {
    DEMO_GROUP_ID,
    DEMO_USER_ID,
    FIXTURE_CATEGORY_ID,
    OTHER_USER_ID,
    seedFixtures,
} from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { categoryResolver } from "../support/category-resolver.js";

const DEMO: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
const PAYER: AuthenticatedContext = { ownerUserId: OTHER_USER_ID, role: UserRole.MEMBER };
const BLOCK_TIMEOUT_MS = 5000;

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    repos = (await createPostgresBackend(dataSource)).repos as typeof repos;
});

type Backend = Pick<
    typeof repos,
    | "groupRepository"
    | "groupMembershipRepository"
    | "expenseCategoryRepository"
    | "ownCategoryRepository"
    | "expenseRepository"
    | "expenseParticipationRepository"
    | "crossBalanceRepository"
    | "unitOfWork"
>;

function splitterFor(
    backend: Backend,
    overrides: {
        participations?: Backend["expenseParticipationRepository"];
        balances?: ICrossBalanceRepository;
    } = {},
): SplitExpense {
    const ledger = new CrossBalanceLedger(overrides.balances ?? backend.crossBalanceRepository);
    return new SplitExpense(
        new CreateExpenseForGroup(
            backend.groupRepository,
            backend.groupMembershipRepository,
            categoryResolver(backend),
            new CreateExpense(
                backend.expenseRepository,
                overrides.participations ?? backend.expenseParticipationRepository,
                ledger,
                backend.unitOfWork,
            ),
            backend.unitOfWork,
        ),
    );
}

const equalInput = (cents: number, groupId = DEMO_GROUP_ID): SplitExpenseInput => ({
    context: DEMO,
    groupId,
    categoryId: FIXTURE_CATEGORY_ID,
    description: "Cena",
    amountInCents: cents,
    split: { type: "equal", participants: [{ userId: DEMO_USER_ID }, { userId: OTHER_USER_ID }] },
});

const split = (cents: number, splitter = splitterFor(repos), groupId = DEMO_GROUP_ID) =>
    splitter.execute(equalInput(cents, groupId));

const netsReader = () =>
    new GetGroupNetBalances(repos.groupRepository, repos.groupMembershipRepository, repos.crossBalanceRepository);

// OTHER debe `cents` a DEMO; en la fila firmada DEMO ordena antes, por eso el saldo almacenado es negativo.
const owe = (cents: number) =>
    repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(cents)),
    ]);

async function stored(groupId = DEMO_GROUP_ID): Promise<number[]> {
    return (await repos.crossBalanceRepository.findByGroup(groupId)).map((row) => row.amount.amountInCents);
}

async function counts(groupId = DEMO_GROUP_ID) {
    const expenses = await repos.expenseRepository.search({ page: 1, limit: 100, groupId, includeDeleted: true });
    const shares = await repos.expenseParticipationRepository.list({ page: 1, limit: 100, includeDeleted: true });
    return { expenses: expenses.total, participations: shares.total };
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

const sumOf = (nets: { net: number }[]) => nets.reduce((acc, entry) => acc + entry.net, 0);

// El pool de pruebas tiene 5 conexiones: quien retiene el hogar, el sondeo de bloqueos y como mucho tres esperando.
void test("R5: tres repartos concurrentes del mismo hogar suman exactamente sus deltas, sin perder un centavo", async () => {
    const results = await whileGroupHeld(3, () => Array.from({ length: 3 }, () => split(101)));
    assert.equal(fulfilled(results), 3);
    // 101 entre dos: 51 al primero (DEMO, el pagador) y 50 a OTHER en cada reparto.
    assert.deepEqual(await stored(), [-150]);
    assert.deepEqual(await counts(), { expenses: 3, participations: 6 });
    const nets = await netsReader().execute({ context: DEMO, groupId: DEMO_GROUP_ID });
    assert.deepEqual(Object.fromEntries(nets.map((entry) => [entry.userId, entry.net])), {
        [DEMO_USER_ID]: 150,
        [OTHER_USER_ID]: -150,
    });
});

void test("R5: repartir, saldar y POST /gastos concurrentes no se interbloquean y suman exacto", async () => {
    await owe(100);
    const settle = new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
    const direct = new CreateExpenseForGroup(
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
    );
    const results = await whileGroupHeld(3, () => [
        split(100),
        settle.execute({
            context: PAYER,
            groupId: DEMO_GROUP_ID,
            fromUserId: OTHER_USER_ID,
            toUserId: DEMO_USER_ID,
            amountInCents: 30,
        }),
        direct.execute({
            context: DEMO,
            groupId: DEMO_GROUP_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            description: "Directo",
            amountInCents: 100,
            split: [
                { userId: DEMO_USER_ID, amountInCents: 50 },
                { userId: OTHER_USER_ID, amountInCents: 50 },
            ],
        }),
    ]);
    assert.equal(fulfilled(results), 3);
    assert.deepEqual(await stored(), [-170]);
});

void test("R11: lecturas concurrentes con repartos ven siempre una combinacion valida de commits y suman 0", async () => {
    const reader = netsReader();
    const debts = new GetGroupDebts(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.crossBalanceRepository,
    );
    const writes = Array.from({ length: 20 }, () => split(100));
    const reads = Array.from({ length: 40 }, async () => reader.execute({ context: DEMO, groupId: DEMO_GROUP_ID }));
    const plans = Array.from({ length: 20 }, async () => debts.execute({ context: DEMO, groupId: DEMO_GROUP_ID }));
    const [, snapshots, planned] = await Promise.all([Promise.all(writes), Promise.all(reads), Promise.all(plans)]);
    for (const nets of snapshots) {
        assert.equal(sumOf(nets), 0);
        const demo = nets.find((entry) => entry.userId === DEMO_USER_ID)?.net ?? 0;
        assert.ok(demo >= 0 && demo <= 20 * 50 && demo % 50 === 0, `neto de DEMO ${String(demo)}`);
    }
    for (const plan of planned) {
        assert.ok(plan.length <= 1);
        assert.ok(plan.every((payment) => payment.debtorId === OTHER_USER_ID && payment.creditorId === DEMO_USER_ID));
    }
    assert.deepEqual(await stored(), [-1000]);
});

void test("R5: un fallo al guardar participaciones revierte el gasto, las participaciones y los saldos", async () => {
    const boom = new Error("fallo inyectado en participaciones");
    let saves = 0;
    const failing = new Proxy(repos.expenseParticipationRepository, {
        get(target, property) {
            if (property === "save") {
                return (...args: unknown[]) => {
                    saves += 1;
                    return saves === 2 ? Promise.reject(boom) : target.save(...(args as [never]));
                };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
    });
    const failure = await split(100, splitterFor(repos, { participations: failing })).catch((error: unknown) => error);
    assert.equal(failure, boom);
    assert.deepEqual(await counts(), { expenses: 0, participations: 0 });
    assert.deepEqual(await stored(), []);
});

void test("R5: un fallo tras el delta de saldos revierte gasto, participaciones y saldo, con el error original", async () => {
    await owe(100);
    const boom = new Error("fallo inyectado tras el delta");
    const failing = new Proxy(repos.crossBalanceRepository, {
        get(target, property) {
            if (property === "applyDeltas") {
                return async (...args: Parameters<ICrossBalanceRepository["applyDeltas"]>) => {
                    await target.applyDeltas(...args);
                    throw boom;
                };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
    });
    const failure = await split(100, splitterFor(repos, { balances: failing })).catch((error: unknown) => error);
    assert.equal(failure, boom);
    assert.deepEqual(await counts(), { expenses: 0, participations: 0 });
    assert.deepEqual(await stored(), [-100]);
});

void test("R5: un reparto de otro hogar no espera al bloqueo del primero", async () => {
    const other = Group.create({ id: randomUUID(), name: "Otro", createdBy: DEMO_USER_ID });
    await repos.groupRepository.save(other);
    for (const userId of [DEMO_USER_ID, OTHER_USER_ID]) {
        await repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: other.id, userId, role: GroupRole.MEMBER }),
        );
    }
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
        await split(100, splitterFor(repos), other.id);
        assert.deepEqual(await stored(other.id), [-50]);
        assert.deepEqual(await stored(), []);
    } finally {
        release();
        await holder;
    }
});

void test("R5: un 40001 transitorio se reintenta una vez y no duplica gasto, participaciones ni saldo", async () => {
    let attempts = 0;
    const flaky = new Proxy(repos.crossBalanceRepository, {
        get(target, property) {
            if (property === "applyDeltas") {
                return (...args: Parameters<ICrossBalanceRepository["applyDeltas"]>) => {
                    attempts += 1;
                    if (attempts === 1) return Promise.reject(new SerializationFailureError("serialization failure"));
                    return target.applyDeltas(...args);
                };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
    });
    const result = await split(101, splitterFor(repos, { balances: flaky }));
    assert.equal(result.participations.length, 2);
    assert.equal(attempts, 2);
    assert.deepEqual(await counts(), { expenses: 1, participations: 2 });
    assert.deepEqual(await stored(), [-50]);
});

void test("R14: memoria y PostgreSQL reparten y calculan netos y deudas igual", async () => {
    const memory = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(memory);
    const backends = [
        { name: "postgres", backend: repos },
        { name: "memoria", backend: memory },
    ] as const;
    const inputs: SplitExpenseInput["split"][] = [
        { type: "equal", participants: [{ userId: DEMO_USER_ID }, { userId: OTHER_USER_ID }] },
        {
            type: "percentage",
            participants: [
                { userId: DEMO_USER_ID, basisPoints: 3333 },
                { userId: OTHER_USER_ID, basisPoints: 6667 },
            ],
        },
        {
            type: "shares",
            participants: [
                { userId: DEMO_USER_ID, shares: 2 },
                { userId: OTHER_USER_ID, shares: 5 },
            ],
        },
        {
            type: "exact",
            participants: [
                { userId: DEMO_USER_ID, amountInCents: 7 },
                { userId: OTHER_USER_ID, amountInCents: 94 },
            ],
        },
    ];
    const observed: Record<string, unknown[]> = {};
    for (const { name, backend } of backends) {
        const splitter = splitterFor(backend as Backend);
        const trail: unknown[] = [];
        for (const request of inputs) {
            const created = await splitter.execute({ ...equalInput(101), split: request });
            trail.push(created.participations.map((share) => `${share.userId}:${String(share.amount.amountInCents)}`));
        }
        const reader = new GetGroupNetBalances(
            backend.groupRepository,
            backend.groupMembershipRepository,
            backend.crossBalanceRepository,
        );
        const debts = new GetGroupDebts(
            backend.groupRepository,
            backend.groupMembershipRepository,
            backend.crossBalanceRepository,
        );
        trail.push(await reader.execute({ context: DEMO, groupId: DEMO_GROUP_ID }));
        trail.push(await debts.execute({ context: DEMO, groupId: DEMO_GROUP_ID }));
        observed[name] = trail;
    }
    assert.deepEqual(observed.postgres, observed.memoria);
});
