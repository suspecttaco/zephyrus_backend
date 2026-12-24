import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { SettlementEventPublisher } from "../src/application/settlement-events.js";
import type { SettlementChangedEvent } from "../src/application/settlement-events.js";
import { CreateSettlement } from "../src/application/use-cases/settlements/create-settlement.js";
import { SettleDebt } from "../src/application/use-cases/settlements/settle-debt.js";
import type { UnitOfWork } from "../src/application/unit-of-work.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { ForbiddenError, InvalidSettlementTransitionError } from "../src/domain/errors.js";
import type { ISettlementHistoryRepository } from "../src/domain/repositories/settlement-history-repository.js";
import { settlementHousehold } from "./support/settlement-household.js";

const { NOTIFIED, VERIFIED_SETTLED, CALCULATED_PENDING } = SettlementStatus;

function probe() {
    const events: SettlementChangedEvent[] = [];
    const state = { inTransaction: false, insideAtPublish: [] as boolean[] };
    const publisher = {
        publish: (event: SettlementChangedEvent) => {
            events.push(event);
            state.insideAtPublish.push(state.inTransaction);
        },
    };
    const watch = (inner: UnitOfWork): UnitOfWork => ({
        run: async (operation) => {
            state.inTransaction = true;
            try {
                return await inner.run(operation);
            } finally {
                state.inTransaction = false;
            }
        },
    });
    return { events, state, publisher, watch };
}

const failingHistory = (inner: ISettlementHistoryRepository): ISettlementHistoryRepository => ({
    append: () => Promise.reject(new Error("fallo del historial")),
    findBySettlement: (id) => inner.findBySettlement(id),
    findById: (id) => inner.findById(id),
    findCreatedBetween: (after, before) => inner.findCreatedBetween(after, before),
});

void test("R5: TransitionSettlement publica tras el commit con el id de la entrada que anadio", async () => {
    const house = await settlementHousehold();
    const seen = probe();
    const settlement = await house.seed(CALCULATED_PENDING);
    const transition = house.transitioner({ unitOfWork: seen.watch(house.repos.unitOfWork), events: seen.publisher });
    await transition.execute({ context: house.people.creditor.context, settlementId: settlement.id, target: NOTIFIED });
    const [entry] = (await house.repos.settlementHistoryRepository.findBySettlement(settlement.id)).slice(-1);
    assert.deepEqual(seen.events, [
        {
            historyEntryId: entry.id,
            settlementId: settlement.id,
            groupId: house.group.id,
            fromStatus: CALCULATED_PENDING,
            toStatus: NOTIFIED,
        },
    ]);
    assert.deepEqual(seen.state.insideAtPublish, [false]);
    assert.notEqual(await house.repos.settlementHistoryRepository.findById(seen.events[0].historyEntryId), null);
});

void test("R5: CreateSettlement y SettleDebt publican la entrada de creacion y de saldar", async () => {
    const house = await settlementHousehold();
    const { repos, people, group } = house;
    const seen = probe();
    const create = new CreateSettlement(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        seen.watch(repos.unitOfWork),
        new CrossBalanceLedger(repos.crossBalanceRepository),
        seen.publisher,
    );
    const created = await create.execute({
        context: people.admin.context,
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 50,
    });
    await house.owe(100);
    const settle = new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        seen.watch(repos.unitOfWork),
        seen.publisher,
    );
    const { settlement } = await settle.execute({
        context: people.debtor.context,
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 40,
    });
    const [createdEntry] = await repos.settlementHistoryRepository.findBySettlement(created.id);
    const [settledEntry] = await repos.settlementHistoryRepository.findBySettlement(settlement.id);
    assert.deepEqual(
        seen.events.map((event) => [event.historyEntryId, event.fromStatus, event.toStatus, event.groupId]),
        [
            [createdEntry.id, null, CALCULATED_PENDING, group.id],
            [settledEntry.id, null, VERIFIED_SETTLED, group.id],
        ],
    );
    assert.deepEqual(seen.state.insideAtPublish, [false, false]);
});

void test("R5: con rollback (el historial falla) no se publica nada y el estado no cambia", async () => {
    const house = await settlementHousehold();
    const seen = probe();
    const settlement = await house.seed(CALCULATED_PENDING);
    const transition = house.transitioner({
        history: failingHistory(house.repos.settlementHistoryRepository),
        events: seen.publisher,
    });
    await assert.rejects(
        transition.execute({ context: house.people.creditor.context, settlementId: settlement.id, target: NOTIFIED }),
        /fallo del historial/,
    );
    assert.deepEqual(seen.events, []);
    assert.equal((await house.repos.settlementRepository.findById(settlement.id))?.status, CALCULATED_PENDING);
});

void test("R5: con rollback en CreateSettlement y SettleDebt no se publica nada", async () => {
    const house = await settlementHousehold();
    const { repos, people, group } = house;
    const seen = probe();
    const history = failingHistory(repos.settlementHistoryRepository);
    const input = {
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 40,
    };
    await house.owe(100);
    await assert.rejects(
        new CreateSettlement(
            repos.groupRepository,
            repos.groupMembershipRepository,
            repos.settlementRepository,
            history,
            repos.unitOfWork,
            new CrossBalanceLedger(repos.crossBalanceRepository),
            seen.publisher,
        ).execute({ context: people.admin.context, ...input }),
        /fallo del historial/,
    );
    await assert.rejects(
        new SettleDebt(
            repos.groupRepository,
            repos.groupMembershipRepository,
            repos.settlementRepository,
            history,
            new CrossBalanceLedger(repos.crossBalanceRepository),
            repos.unitOfWork,
            seen.publisher,
        ).execute({ context: people.debtor.context, ...input }),
        /fallo del historial/,
    );
    assert.deepEqual(seen.events, []);
});

void test("R5: un 403 o un 409 del caso de uso no publican", async () => {
    const house = await settlementHousehold();
    const seen = probe();
    const pending = await house.seed(CALCULATED_PENDING);
    const settled = await house.seed(VERIFIED_SETTLED);
    const transition = house.transitioner({ events: seen.publisher });
    await assert.rejects(
        transition.execute({ context: house.people.third.context, settlementId: pending.id, target: NOTIFIED }),
        ForbiddenError,
    );
    await assert.rejects(
        transition.execute({ context: house.people.creditor.context, settlementId: settled.id, target: NOTIFIED }),
        InvalidSettlementTransitionError,
    );
    assert.deepEqual(seen.events, []);
});

void test("R5: con el publicador real, un observador que lanza no altera el resultado del caso de uso", async () => {
    const house = await settlementHousehold();
    const settlement = await house.seed(CALCULATED_PENDING);
    const publisher = new SettlementEventPublisher(() => undefined);
    publisher.subscribe({
        onSettlementChanged: () => {
            throw new Error("el observador no debe afectar");
        },
    });
    const updated = await house
        .transitioner({ events: publisher })
        .execute({ context: house.people.creditor.context, settlementId: settlement.id, target: NOTIFIED });
    assert.equal(updated.status, NOTIFIED);
    assert.equal((await house.repos.settlementRepository.findById(settlement.id))?.status, NOTIFIED);
});
