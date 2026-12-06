import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "../../src/domain/entities/group.js";
import { MovementCategory, MovementType } from "../../src/domain/enums.js";
import { addAccount, addExpense, addMovement, addShare, INSIDE, REPORT_RANGE } from "../support/report-facts.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

export function defineReportDataContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`report data contract: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R8: expenseFacts devuelve datos planos y excluye eliminados y otros hogares", () =>
            withBackend(async (repos) => {
                const kept = await addExpense(repos, { amountInCents: 1234, paidBy: OTHER_USER_ID });
                await addExpense(repos, { amountInCents: 500, deleted: true });
                const otherGroup = Group.restore({
                    id: randomUUID(),
                    name: "Otro",
                    description: null,
                    createdBy: DEMO_USER_ID,
                    createdAt: new Date("2026-01-01T00:00:00Z"),
                    updatedAt: new Date("2026-01-01T00:00:00Z"),
                    deletedAt: null,
                });
                await repos.groupRepository.save(otherGroup);
                await addExpense(repos, { groupId: otherGroup.id, amountInCents: 999 });

                assert.deepEqual(await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, REPORT_RANGE, 100), [
                    {
                        id: kept.id,
                        categoryId: FIXTURE_CATEGORY_ID,
                        paidBy: OTHER_USER_ID,
                        amountInCents: 1234,
                        date: INSIDE,
                    },
                ]);
            }));

        void test("R8: el intervalo es semiabierto [from, to)", () =>
            withBackend(async (repos) => {
                const atFrom = await addExpense(repos, { amountInCents: 1, date: REPORT_RANGE.from });
                await addExpense(repos, { amountInCents: 2, date: REPORT_RANGE.to });
                await addExpense(repos, { amountInCents: 3, date: new Date(REPORT_RANGE.from.getTime() - 1) });
                const last = await addExpense(repos, {
                    amountInCents: 4,
                    date: new Date(REPORT_RANGE.to.getTime() - 1),
                });
                const facts = await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, REPORT_RANGE, 100);
                assert.deepEqual(facts.map((fact) => fact.id).sort(), [atFrom.id, last.id].sort());
            }));

        void test("R8: expenseFacts respeta limit", () =>
            withBackend(async (repos) => {
                for (let index = 0; index < 5; index += 1) await addExpense(repos, { amountInCents: index + 1 });
                assert.equal((await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, REPORT_RANGE, 3)).length, 3);
                assert.equal(
                    (await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, REPORT_RANGE, 100)).length,
                    5,
                );
            }));

        void test("R8: shareFacts excluye participaciones eliminadas, gastos eliminados, otro periodo y respeta limit", () =>
            withBackend(async (repos) => {
                const live = await addExpense(repos, { amountInCents: 1000 });
                const keptShare = await addShare(repos, live.id, DEMO_USER_ID, 600);
                const removedShare = await addShare(repos, live.id, OTHER_USER_ID, 400);
                await repos.expenseParticipationRepository.softDelete(removedShare.id, new Date());
                const removedExpense = await addExpense(repos, { amountInCents: 700, deleted: true });
                await addShare(repos, removedExpense.id, DEMO_USER_ID, 700);
                const outside = await addExpense(repos, { amountInCents: 800, date: REPORT_RANGE.to });
                await addShare(repos, outside.id, DEMO_USER_ID, 800);

                assert.deepEqual(await repos.reportDataRepository.shareFacts(DEMO_GROUP_ID, REPORT_RANGE, 100), [
                    { expenseId: live.id, userId: keptShare.userId, amountInCents: 600 },
                ]);
                assert.deepEqual(await repos.reportDataRepository.shareFacts(DEMO_GROUP_ID, REPORT_RANGE, 0), []);
            }));

        void test("R8: movementFacts solo trae EXPENSE de las cuentas indicadas dentro del intervalo", () =>
            withBackend(async (repos) => {
                const mine = await addAccount(repos);
                const other = await addAccount(repos);
                await addMovement(repos, mine.id, { amountInCents: 300, category: MovementCategory.GROCERIES });
                await addMovement(repos, mine.id, { amountInCents: 50 });
                await addMovement(repos, mine.id, { type: MovementType.INCOME, amountInCents: 9000 });
                await addMovement(repos, mine.id, { type: MovementType.TRANSFER, amountInCents: 70, to: other.id });
                await addMovement(repos, mine.id, { amountInCents: 11, date: REPORT_RANGE.to });
                await addMovement(repos, mine.id, { amountInCents: 12, date: REPORT_RANGE.from });
                await addMovement(repos, other.id, { amountInCents: 5000 });

                const facts = await repos.reportDataRepository.movementFacts([mine.id], REPORT_RANGE, 100);
                assert.deepEqual(
                    facts
                        .map((fact) => [fact.accountId, fact.category, fact.amountInCents] as const)
                        .sort((a, b) => a[2] - b[2]),
                    [
                        [mine.id, null, 12],
                        [mine.id, null, 50],
                        [mine.id, MovementCategory.GROCERIES, 300],
                    ],
                );
                assert.equal((await repos.reportDataRepository.movementFacts([mine.id], REPORT_RANGE, 2)).length, 2);
                assert.equal(
                    (await repos.reportDataRepository.movementFacts([mine.id, other.id], REPORT_RANGE, 100)).length,
                    4,
                );
            }));

        void test("R8: movementFacts con una lista vacia de cuentas devuelve vacio", () =>
            withBackend(async (repos) => {
                assert.deepEqual(await repos.reportDataRepository.movementFacts([], REPORT_RANGE, 100), []);
            }));
    });
}
