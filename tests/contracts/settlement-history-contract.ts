import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { SettlementTransition } from "../../src/domain/entities/settlement-transition.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, CANCELLED } = SettlementStatus;

export async function seedSettlement(repos: ContractRepositories): Promise<SettlementPayment> {
    const settlement = SettlementPayment.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        fromUserId: OTHER_USER_ID,
        toUserId: DEMO_USER_ID,
        amountInCents: 500,
    });
    await repos.settlementRepository.save(settlement);
    return settlement;
}

export function transitionEntry(
    settlementId: string,
    fromStatus: SettlementStatus | null,
    toStatus: SettlementStatus,
    overrides: Partial<{ createdAt: Date; notes: string | null; actorUserId: string }> = {},
): SettlementTransition {
    return SettlementTransition.restore({
        id: randomUUID(),
        settlementId,
        fromStatus,
        toStatus,
        actorUserId: overrides.actorUserId ?? DEMO_USER_ID,
        notes: overrides.notes ?? null,
        createdAt: overrides.createdAt ?? new Date(),
    });
}

export function defineSettlementHistoryRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`settlement history repository contract: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R10: una liquidacion sin historial devuelve una lista vacia", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                assert.deepEqual(await repos.settlementHistoryRepository.findBySettlement(settlement.id), []);
                assert.deepEqual(await repos.settlementHistoryRepository.findBySettlement(randomUUID()), []);
                assert.deepEqual(await repos.settlementHistoryRepository.findBySettlement("no-es-uuid"), []);
            }));

        void test("R10: append y lectura conservan todos los campos de la entrada", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                const entry = transitionEntry(settlement.id, CALCULATED_PENDING, NOTIFIED, {
                    notes: "avisado por chat",
                    actorUserId: OTHER_USER_ID,
                });
                await repos.settlementHistoryRepository.append(entry);
                const [stored] = await repos.settlementHistoryRepository.findBySettlement(settlement.id);
                assert.deepEqual(stored.toProps(), entry.toProps());
            }));

        void test("R10: la entrada de creacion conserva fromStatus null", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                await repos.settlementHistoryRepository.append(
                    transitionEntry(settlement.id, null, CALCULATED_PENDING),
                );
                const [stored] = await repos.settlementHistoryRepository.findBySettlement(settlement.id);
                assert.equal(stored.fromStatus, null);
                assert.equal(stored.toStatus, CALCULATED_PENDING);
            }));

        void test("R10: la lectura es cronologica y, en empate de instante, por orden de insercion", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                const same = new Date("2030-05-01T12:00:00.000Z");
                const first = transitionEntry(settlement.id, null, CALCULATED_PENDING, { createdAt: same });
                const second = transitionEntry(settlement.id, CALCULATED_PENDING, NOTIFIED, { createdAt: same });
                const third = transitionEntry(settlement.id, NOTIFIED, PAID_UNDER_REVIEW, { createdAt: same });
                const earlier = transitionEntry(settlement.id, PAID_UNDER_REVIEW, CANCELLED, {
                    createdAt: new Date("2030-05-01T11:00:00.000Z"),
                });
                for (const entry of [first, second, third, earlier]) {
                    await repos.settlementHistoryRepository.append(entry);
                }
                const ids = (await repos.settlementHistoryRepository.findBySettlement(settlement.id)).map((e) => e.id);
                assert.deepEqual(ids, [earlier.id, first.id, second.id, third.id]);
            }));

        void test("R10: el historial de una liquidacion no incluye entradas de otra", () =>
            withBackend(async (repos) => {
                const one = await seedSettlement(repos);
                const other = await seedSettlement(repos);
                const mine = transitionEntry(one.id, null, CALCULATED_PENDING);
                const theirs = transitionEntry(other.id, null, CALCULATED_PENDING);
                await repos.settlementHistoryRepository.append(mine);
                await repos.settlementHistoryRepository.append(theirs);
                const read = await repos.settlementHistoryRepository.findBySettlement(one.id);
                assert.deepEqual(
                    read.map((entry) => entry.id),
                    [mine.id],
                );
            }));

        void test("R2: findById devuelve la entrada completa y null para ausente o mal formado", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                const entry = transitionEntry(settlement.id, CALCULATED_PENDING, NOTIFIED, { notes: "aviso" });
                await repos.settlementHistoryRepository.append(entry);
                assert.deepEqual(
                    (await repos.settlementHistoryRepository.findById(entry.id))?.toProps(),
                    entry.toProps(),
                );
                assert.equal(await repos.settlementHistoryRepository.findById(randomUUID()), null);
                assert.equal(await repos.settlementHistoryRepository.findById("no-es-uuid"), null);
            }));

        void test("R2: findCreatedBetween incluye after, excluye before y ordena cronologicamente con desempate por insercion", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                const at = (minute: number) => new Date(Date.UTC(2026, 2, 1, 12, minute));
                const late = transitionEntry(settlement.id, null, CALCULATED_PENDING, { createdAt: at(30) });
                const tieFirst = transitionEntry(settlement.id, CALCULATED_PENDING, NOTIFIED, { createdAt: at(10) });
                const tieSecond = transitionEntry(settlement.id, NOTIFIED, PAID_UNDER_REVIEW, { createdAt: at(10) });
                const before = transitionEntry(settlement.id, PAID_UNDER_REVIEW, CANCELLED, { createdAt: at(0) });
                for (const entry of [late, tieFirst, tieSecond, before]) {
                    await repos.settlementHistoryRepository.append(entry);
                }
                const ids = async (from: number, to: number) =>
                    (await repos.settlementHistoryRepository.findCreatedBetween(at(from), at(to))).map((e) => e.id);
                assert.deepEqual(await ids(0, 40), [before.id, tieFirst.id, tieSecond.id, late.id]);
                assert.deepEqual(await ids(10, 30), [tieFirst.id, tieSecond.id]);
                assert.deepEqual(await ids(10, 31), [tieFirst.id, tieSecond.id, late.id]);
                assert.deepEqual(await ids(31, 40), []);
            }));

        void test("R10: el repositorio no expone operaciones de escritura distintas de append", () =>
            withBackend((repos) => {
                const names = Object.getOwnPropertyNames(Object.getPrototypeOf(repos.settlementHistoryRepository));
                assert.deepEqual(
                    names.filter((name) => /^(update|delete|remove|save|softDelete|clear)/.test(name)),
                    [],
                );
                return Promise.resolve();
            }));

        void test("R10: una entrada dentro de una transaccion que falla se revierte con la UoW", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                await repos.settlementHistoryRepository.append(
                    transitionEntry(settlement.id, null, CALCULATED_PENDING),
                );
                await assert.rejects(
                    repos.unitOfWork.run(async () => {
                        await repos.settlementHistoryRepository.append(
                            transitionEntry(settlement.id, CALCULATED_PENDING, NOTIFIED),
                        );
                        throw new Error("fallo tras el append");
                    }),
                    /fallo tras el append/,
                );
                const read = await repos.settlementHistoryRepository.findBySettlement(settlement.id);
                assert.deepEqual(
                    read.map((entry) => entry.toStatus),
                    [CALCULATED_PENDING],
                );
            }));

        void test("R10: una entrada dentro de una transaccion que termina bien se conserva", () =>
            withBackend(async (repos) => {
                const settlement = await seedSettlement(repos);
                await repos.unitOfWork.run(() =>
                    repos.settlementHistoryRepository.append(transitionEntry(settlement.id, null, CALCULATED_PENDING)),
                );
                assert.equal((await repos.settlementHistoryRepository.findBySettlement(settlement.id)).length, 1);
            }));
    });
}
