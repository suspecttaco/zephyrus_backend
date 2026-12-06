import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { TransitionSettlement } from "../../src/application/use-cases/settlements/transition-settlement.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { SettlementStatus, UserRole } from "../../src/domain/enums.js";
import { BusinessConflictError, InvalidSettlementTransitionError } from "../../src/domain/errors.js";
import type { ISettlementHistoryRepository } from "../../src/domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const { NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED } = SettlementStatus;

// DEMO administra el hogar, así que puede ejecutar cualquier transición; OTHER es el deudor.
const ADMIN: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };

export function defineSettlementTransitionScenarios(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`settlement transitions: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const ledgerOf = (repos: ContractRepositories) => new CrossBalanceLedger(repos.crossBalanceRepository);
        const owe = (repos: ContractRepositories, cents: number) =>
            ledgerOf(repos).record({ groupId: DEMO_GROUP_ID, paidBy: DEMO_USER_ID }, [
                { userId: OTHER_USER_ID, amount: Money.fromCents(cents) },
            ]);
        const balance = async (repos: ContractRepositories) =>
            (await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).map((row) =>
                Math.abs(row.amount.amountInCents),
            );
        async function seed(repos: ContractRepositories, status: SettlementStatus, amountInCents = 40) {
            let settlement = SettlementPayment.create({
                id: randomUUID(),
                groupId: DEMO_GROUP_ID,
                fromUserId: OTHER_USER_ID,
                toUserId: DEMO_USER_ID,
                amountInCents,
            });
            const path = {
                [SettlementStatus.CALCULATED_PENDING]: [],
                [NOTIFIED]: [NOTIFIED],
                [PAID_UNDER_REVIEW]: [NOTIFIED, PAID_UNDER_REVIEW],
                [VERIFIED_SETTLED]: [NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED],
                [SettlementStatus.CANCELLED]: [SettlementStatus.CANCELLED],
            }[status];
            for (const step of path) settlement = settlement.transitionTo(step, new Date());
            await repos.settlementRepository.save(settlement);
            return settlement;
        }
        const transitioner = (
            repos: ContractRepositories,
            overrides: { settlements?: ISettlementRepository; history?: ISettlementHistoryRepository } = {},
        ) =>
            new TransitionSettlement(
                {
                    groups: repos.groupRepository,
                    memberships: repos.groupMembershipRepository,
                    settlements: overrides.settlements ?? repos.settlementRepository,
                },
                overrides.history ?? repos.settlementHistoryRepository,
                ledgerOf(repos),
                repos.unitOfWork,
            );
        const run = (useCase: TransitionSettlement, settlementId: string, target: SettlementStatus, context = ADMIN) =>
            useCase.execute({ context, settlementId, target });

        void test("R9: dos transiciones iguales simultaneas sobre la misma liquidacion aplican una y la otra da 409", () =>
            withBackend(async (repos) => {
                const settlement = await seed(repos, SettlementStatus.CALCULATED_PENDING);
                const useCase = transitioner(repos);
                const results = await Promise.allSettled([
                    run(useCase, settlement.id, NOTIFIED),
                    run(useCase, settlement.id, NOTIFIED),
                ]);
                assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
                const rejected = results.filter(
                    (result): result is PromiseRejectedResult => result.status === "rejected",
                );
                assert.ok(rejected[0].reason instanceof InvalidSettlementTransitionError);
                const entries = await repos.settlementHistoryRepository.findBySettlement(settlement.id);
                assert.equal(entries.length, 1);
            }));

        void test("R9: dos verificaciones simultaneas de liquidaciones distintas que exceden la deuda dan un exito y un 409", () =>
            withBackend(async (repos) => {
                await owe(repos, 60);
                const first = await seed(repos, PAID_UNDER_REVIEW, 40);
                const second = await seed(repos, PAID_UNDER_REVIEW, 40);
                const useCase = transitioner(repos);
                const results = await Promise.allSettled([
                    run(useCase, first.id, VERIFIED_SETTLED),
                    run(useCase, second.id, VERIFIED_SETTLED),
                ]);
                assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
                const rejected = results.filter(
                    (result): result is PromiseRejectedResult => result.status === "rejected",
                );
                assert.ok(rejected[0].reason instanceof BusinessConflictError);
                assert.deepEqual(await balance(repos), [20]);
                const statuses = await Promise.all(
                    [first, second].map(async (entry) => (await repos.settlementRepository.findById(entry.id))?.status),
                );
                assert.deepEqual(statuses.sort(), [PAID_UNDER_REVIEW, VERIFIED_SETTLED]);
            }));

        void test("R9: una verificacion y un gasto del mismo hogar, simultaneos, terminan y suman exacto", () =>
            withBackend(async (repos) => {
                await owe(repos, 100);
                const settlement = await seed(repos, PAID_UNDER_REVIEW, 30);
                const create = new CreateExpense(
                    repos.expenseRepository,
                    repos.expenseParticipationRepository,
                    ledgerOf(repos),
                    repos.unitOfWork,
                );
                const results = await Promise.allSettled([
                    run(transitioner(repos), settlement.id, VERIFIED_SETTLED),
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
                assert.deepEqual(
                    results.map((result) => result.status),
                    ["fulfilled", "fulfilled"],
                );
                assert.deepEqual(await balance(repos), [120]);
            }));

        void test("R9: si falla el append del historial tras el saldo y el guardado, saldo, liquidacion e historial quedan intactos", () =>
            withBackend(async (repos) => {
                await owe(repos, 100);
                const settlement = await seed(repos, PAID_UNDER_REVIEW);
                const boom = new Error("fallo inyectado en el historial");
                const failing: ISettlementHistoryRepository = {
                    append: () => Promise.reject(boom),
                    findBySettlement: (id) => repos.settlementHistoryRepository.findBySettlement(id),
                    findById: (id) => repos.settlementHistoryRepository.findById(id),
                    findCreatedBetween: (after, before) =>
                        repos.settlementHistoryRepository.findCreatedBetween(after, before),
                };
                const failure = await run(
                    transitioner(repos, { history: failing }),
                    settlement.id,
                    VERIFIED_SETTLED,
                ).catch((error: unknown) => error);
                assert.equal(failure, boom);
                assert.deepEqual(await balance(repos), [100]);
                assert.equal((await repos.settlementRepository.findById(settlement.id))?.status, PAID_UNDER_REVIEW);
                assert.deepEqual(await repos.settlementHistoryRepository.findBySettlement(settlement.id), []);
                await run(transitioner(repos), settlement.id, VERIFIED_SETTLED);
                assert.deepEqual(await balance(repos), [60]);
            }));

        void test("R9: si falla el guardado de la liquidacion tras el saldo, el saldo queda intacto", () =>
            withBackend(async (repos) => {
                await owe(repos, 100);
                const settlement = await seed(repos, PAID_UNDER_REVIEW);
                const boom = new Error("fallo inyectado al guardar");
                const failing: ISettlementRepository = {
                    findById: (id, options) => repos.settlementRepository.findById(id, options),
                    search: (query) => repos.settlementRepository.search(query),
                    findVerifiedByGroup: (groupId) => repos.settlementRepository.findVerifiedByGroup(groupId),
                    save: () => Promise.reject(boom),
                    softDelete: (id, at) => repos.settlementRepository.softDelete(id, at),
                };
                const failure = await run(
                    transitioner(repos, { settlements: failing }),
                    settlement.id,
                    VERIFIED_SETTLED,
                ).catch((error: unknown) => error);
                assert.equal(failure, boom);
                assert.deepEqual(await balance(repos), [100]);
                assert.deepEqual(await repos.settlementHistoryRepository.findBySettlement(settlement.id), []);
            }));
    });
}
