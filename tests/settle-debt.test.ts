import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { SettleDebt } from "../src/application/use-cases/settlements/settle-debt.js";
import { SettlementStatus, UserRole } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    DebtAlreadySettledError,
    ForbiddenError,
    NoBalanceToSettleError,
    SettlementExceedsDebtError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import type { ICrossBalanceRepository } from "../src/domain/repositories/cross-balance-repository.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";

const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({ ownerUserId, role });

async function setup(wrap?: (balances: ICrossBalanceRepository) => ICrossBalanceRepository) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const balances = wrap ? wrap(repos.crossBalanceRepository) : repos.crossBalanceRepository;
    const ledger = new CrossBalanceLedger(balances);
    const settle = new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        ledger,
        repos.unitOfWork,
    );
    // OTHER debe `cents` a DEMO; la fila firmada es negativa porque DEMO ordena antes. `balance` devuelve magnitudes.
    const owe = (cents: number) =>
        new CrossBalanceLedger(repos.crossBalanceRepository).record({ groupId: DEMO_GROUP_ID, paidBy: DEMO_USER_ID }, [
            { userId: OTHER_USER_ID, amount: Money.fromCents(cents) },
        ]);
    const balance = async () =>
        (await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).map((row) =>
            Math.abs(row.amount.amountInCents),
        );
    const settlements = async () =>
        (await repos.settlementRepository.search({ page: 1, limit: 50, groupId: DEMO_GROUP_ID })).items;
    const pay = (cents: number, overrides: Record<string, unknown> = {}) =>
        settle.execute({
            context: ctx(OTHER_USER_ID),
            groupId: DEMO_GROUP_ID,
            fromUserId: OTHER_USER_ID,
            toUserId: DEMO_USER_ID,
            amountInCents: cents,
            ...overrides,
        });
    return { repos, ledger, owe, balance, settlements, pay };
}

void test("R5: sin fila del par, settle responde NoBalanceToSettleError y no escribe", async () => {
    const { repos, ledger } = await setup();
    await assert.rejects(
        ledger.settle(DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(10)),
        NoBalanceToSettleError,
    );
    assert.deepEqual(await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID), []);
});

void test("R5: con la dirección contraria no hay deuda de quien paga", async () => {
    const { ledger, owe, balance } = await setup();
    await owe(100);
    await assert.rejects(
        ledger.settle(DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, Money.fromCents(10)),
        NoBalanceToSettleError,
    );
    assert.deepEqual(await balance(), [100]);
});

void test("R5: una fila en 0 responde DebtAlreadySettledError", async () => {
    const { ledger, owe, balance } = await setup();
    await owe(100);
    await ledger.settle(DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(100));
    await assert.rejects(
        ledger.settle(DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(1)),
        DebtAlreadySettledError,
    );
    assert.deepEqual(await balance(), [0]);
});

void test("R5: un monto mayor que la deuda responde SettlementExceedsDebtError y los tres son 409 de dominio", async () => {
    const { ledger, owe, balance } = await setup();
    await owe(100);
    const failure = await ledger
        .settle(DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(101))
        .catch((error: unknown) => error);
    assert.ok(failure instanceof SettlementExceedsDebtError);
    assert.ok(failure instanceof BusinessConflictError);
    assert.ok(new NoBalanceToSettleError("x") instanceof BusinessConflictError);
    assert.ok(new DebtAlreadySettledError("x") instanceof BusinessConflictError);
    assert.deepEqual(await balance(), [100]);
});

void test("R6: un pago parcial resta y devuelve lo que queda; el total deja 0", async () => {
    const { ledger, owe, balance } = await setup();
    await owe(100);
    const left = await ledger.settle(DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(40));
    assert.equal(left.amountInCents, 60);
    assert.deepEqual(await balance(), [60]);
    const zero = await ledger.settle(DEMO_GROUP_ID, OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(60));
    assert.equal(zero.amountInCents, 0);
    assert.deepEqual(await balance(), [0]);
});

void test("R6: los ids en mayusculas se comparan en minusculas", async () => {
    const { ledger, owe, balance } = await setup();
    await owe(100);
    const left = await ledger.settle(
        DEMO_GROUP_ID,
        OTHER_USER_ID.toUpperCase(),
        DEMO_USER_ID.toUpperCase(),
        Money.fromCents(30),
    );
    assert.equal(left.amountInCents, 70);
    assert.deepEqual(await balance(), [70]);
});

void test("R6: SettleDebt reduce el saldo y guarda un pago VERIFIED_SETTLED con paidAt = verifiedAt", async () => {
    const { owe, balance, settlements, pay } = await setup();
    await owe(100);
    const { settlement, remaining } = await pay(40, { notes: "efectivo" });
    assert.equal(remaining.amountInCents, 60);
    assert.equal(settlement.status, SettlementStatus.VERIFIED_SETTLED);
    assert.ok(settlement.paidAt instanceof Date);
    assert.equal(settlement.paidAt.getTime(), settlement.verifiedAt?.getTime());
    assert.equal(settlement.notes, "efectivo");
    assert.deepEqual(await balance(), [60]);
    assert.equal((await settlements()).length, 1);
});

void test("R5: un 409 de deuda no guarda ninguna liquidacion", async () => {
    const { owe, balance, settlements, pay } = await setup();
    await owe(100);
    await assert.rejects(pay(101), SettlementExceedsDebtError);
    assert.deepEqual(await balance(), [100]);
    assert.deepEqual(await settlements(), []);
});

void test("R3: un miembro que paga por otro y un usuario ajeno reciben ForbiddenError", async () => {
    const { owe, balance, pay } = await setup();
    await owe(100);
    await assert.rejects(
        pay(10, { context: ctx(OTHER_USER_ID), fromUserId: DEMO_USER_ID, toUserId: OTHER_USER_ID }),
        ForbiddenError,
    );
    await assert.rejects(pay(10, { context: ctx(randomUUID()) }), ForbiddenError);
    assert.deepEqual(await balance(), [100]);
});

void test("R3: el administrador del hogar registra el pago de otro miembro", async () => {
    const { owe, balance, pay } = await setup();
    await owe(100);
    const { remaining } = await pay(25, { context: ctx(DEMO_USER_ID) });
    assert.equal(remaining.amountInCents, 75);
    assert.deepEqual(await balance(), [75]);
});

void test("R4: mismo usuario, hogar inexistente y no miembros responden UnprocessableEntityError", async () => {
    const { owe, balance, pay } = await setup();
    await owe(100);
    await assert.rejects(
        pay(10, { context: ctx(DEMO_USER_ID), fromUserId: DEMO_USER_ID, toUserId: DEMO_USER_ID }),
        UnprocessableEntityError,
    );
    await assert.rejects(
        pay(10, { context: ctx(DEMO_USER_ID, UserRole.HOUSEHOLD_ADMIN), groupId: randomUUID() }),
        UnprocessableEntityError,
    );
    await assert.rejects(pay(10, { context: ctx(DEMO_USER_ID), toUserId: randomUUID() }), UnprocessableEntityError);
    assert.deepEqual(await balance(), [100]);
});

void test("R7: lockGroup es la primera llamada y precede a la lectura bloqueada del par y al delta", async () => {
    const events: string[] = [];
    const { owe, pay } = await setup((inner) => ({
        findByGroup: (groupId) => inner.findByGroup(groupId),
        lockGroup: (groupId) => {
            events.push("lock");
            return inner.lockGroup(groupId);
        },
        findPairsForUpdate: (groupId, pairs) => {
            events.push("read");
            return inner.findPairsForUpdate(groupId, pairs);
        },
        applyDeltas: (groupId, deltas) => {
            events.push("apply");
            return inner.applyDeltas(groupId, deltas);
        },
    }));
    await owe(100);
    events.length = 0;
    await pay(10);
    assert.deepEqual(events, ["lock", "read", "apply"]);
});

void test("R8: si falla el guardado de la liquidacion tras el delta, el saldo queda intacto", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const boom = new Error("save failed");
    const settle = new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        new Proxy(repos.settlementRepository, {
            get(target, property) {
                if (property === "save") return () => Promise.reject(boom);
                const value: unknown = Reflect.get(target, property, target);
                return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
            },
        }),
        repos.settlementHistoryRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
    const ledger = new CrossBalanceLedger(repos.crossBalanceRepository);
    await ledger.record({ groupId: DEMO_GROUP_ID, paidBy: DEMO_USER_ID }, [
        { userId: OTHER_USER_ID, amount: Money.fromCents(100) },
    ]);
    const failure = await settle
        .execute({
            context: ctx(OTHER_USER_ID),
            groupId: DEMO_GROUP_ID,
            fromUserId: OTHER_USER_ID,
            toUserId: DEMO_USER_ID,
            amountInCents: 40,
        })
        .catch((error: unknown) => error);
    assert.equal(failure, boom);
    const rows = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.deepEqual(
        rows.map((row) => Math.abs(row.amount.amountInCents)),
        [100],
    );
});
