import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { TransitionSettlement } from "../../src/application/use-cases/settlements/transition-settlement.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { SettlementStatus, UserRole } from "../../src/domain/enums.js";
import { BusinessConflictError } from "../../src/domain/errors.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { defineSettlementTransitionScenarios } from "../contracts/settlement-transition-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const { NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED } = SettlementStatus;
const ADMIN: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
const BLOCK_TIMEOUT_MS = 5000;

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineSettlementTransitionScenarios("postgres", () => createPostgresBackend(dataSource));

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

// Las operaciones arrancan a la vez y esperan en lockGroup mientras alguien tiene el hogar: fuerza la carrera real.
async function whileGroupHeld(waiters: number, launch: () => Promise<unknown>[]) {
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

async function seed(status: SettlementStatus, amountInCents = 40): Promise<SettlementPayment> {
    let settlement = SettlementPayment.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        fromUserId: OTHER_USER_ID,
        toUserId: DEMO_USER_ID,
        amountInCents,
    });
    const path = status === PAID_UNDER_REVIEW ? [NOTIFIED, PAID_UNDER_REVIEW] : status === NOTIFIED ? [NOTIFIED] : [];
    for (const step of path) settlement = settlement.transitionTo(step, new Date());
    await repos.settlementRepository.save(settlement);
    return settlement;
}

async function setup(): Promise<TransitionSettlement> {
    repos = (await createPostgresBackend(dataSource)).repos as typeof repos;
    return new TransitionSettlement(
        {
            groups: repos.groupRepository,
            memberships: repos.groupMembershipRepository,
            settlements: repos.settlementRepository,
        },
        repos.settlementHistoryRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
}

const stored = async (): Promise<number[]> =>
    (await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).map((row) => row.amount.amountInCents);

void test("R9: ambas transiciones esperan en el bloqueo del hogar y, al entrar, la segunda relee el estado y da 409", async () => {
    const transition = await setup();
    const settlement = await seed(SettlementStatus.CALCULATED_PENDING);
    const results = await whileGroupHeld(2, () => [
        transition.execute({ context: ADMIN, settlementId: settlement.id, target: NOTIFIED }),
        transition.execute({ context: ADMIN, settlementId: settlement.id, target: NOTIFIED }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.ok(rejected[0].reason instanceof BusinessConflictError);
    assert.equal((await repos.settlementHistoryRepository.findBySettlement(settlement.id)).length, 1);
});

void test("R9: dos verificaciones concurrentes que exceden la deuda dejan un 409 y el saldo en 20", async () => {
    const transition = await setup();
    await new CrossBalanceLedger(repos.crossBalanceRepository).record(
        { groupId: DEMO_GROUP_ID, paidBy: DEMO_USER_ID },
        [{ userId: OTHER_USER_ID, amount: Money.fromCents(60) }],
    );
    const first = await seed(PAID_UNDER_REVIEW);
    const second = await seed(PAID_UNDER_REVIEW);
    const results = await whileGroupHeld(2, () => [
        transition.execute({ context: ADMIN, settlementId: first.id, target: VERIFIED_SETTLED }),
        transition.execute({ context: ADMIN, settlementId: second.id, target: VERIFIED_SETTLED }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.deepEqual(await stored(), [-20]);
});

void test("R9: la verificacion confirmada en Postgres deja la liquidacion VERIFIED_SETTLED, el saldo reducido y una entrada", async () => {
    const transition = await setup();
    await new CrossBalanceLedger(repos.crossBalanceRepository).record(
        { groupId: DEMO_GROUP_ID, paidBy: DEMO_USER_ID },
        [{ userId: OTHER_USER_ID, amount: Money.fromCents(100) }],
    );
    const settlement = await seed(PAID_UNDER_REVIEW);
    const verified = await transition.execute({
        context: ADMIN,
        settlementId: settlement.id,
        target: VERIFIED_SETTLED,
        notes: "recibido",
    });
    assert.equal(verified.status, VERIFIED_SETTLED);
    assert.deepEqual(await stored(), [-60]);
    const saved = await repos.settlementRepository.findById(settlement.id);
    assert.equal(saved?.status, VERIFIED_SETTLED);
    const [entry] = await repos.settlementHistoryRepository.findBySettlement(settlement.id);
    assert.equal(entry.fromStatus, PAID_UNDER_REVIEW);
    assert.equal(entry.toStatus, VERIFIED_SETTLED);
    assert.equal(entry.actorUserId, DEMO_USER_ID);
    assert.equal(entry.notes, "recibido");
});
