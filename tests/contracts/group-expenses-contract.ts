import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { CalculateGroupBalance } from "../../src/application/use-cases/calculate-group-balance.js";
import { CreateExpense, type CreateExpenseInput } from "../../src/application/use-cases/create-expense.js";
import { GetGroupLedger } from "../../src/application/use-cases/get-group-ledger.js";
import { GetMonthlyReport } from "../../src/application/use-cases/reports/get-monthly-report.js";
import type { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { UserRole } from "../../src/domain/enums.js";
import { ExpenseSplitMismatchError, InvalidExpenseError } from "../../src/domain/errors.js";
import type { ILoanRepository } from "../../src/domain/repositories/loan-repository.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";

const noLoans: ILoanRepository = {
    findById: () => Promise.resolve(null),
    findByGroup: () => Promise.resolve([]),
    search: () => Promise.resolve({ items: [], total: 0 }),
    save: () => Promise.resolve(),
};

function monthlyReport(repos: ContractRepositories, month: number) {
    return new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        installmentPurchases: repos.installmentPurchaseRepository,
    }).execute({
        context: { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER },
        groupId: DEMO_GROUP_ID,
        month: { year: 2026, month },
    });
}

function input(overrides: Partial<CreateExpenseInput> = {}): CreateExpenseInput {
    return {
        groupId: DEMO_GROUP_ID,
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        amountInCents: 100_000,
        description: "Renta",
        split: [
            { userId: DEMO_USER_ID, amountInCents: 50_000 },
            { userId: OTHER_USER_ID, amountInCents: 50_000 },
        ],
        ...overrides,
    };
}

function creator(repos: ContractRepositories): CreateExpense {
    return new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
}

function balance(repos: ContractRepositories): CalculateGroupBalance {
    return new CalculateGroupBalance(repos.expenseRepository, repos.expenseParticipationRepository, noLoans);
}

async function assertNothingStored(repos: ContractRepositories): Promise<void> {
    assert.equal((await repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true })).total, 0);
    assert.equal(
        (await repos.expenseParticipationRepository.list({ page: 1, limit: 10, includeDeleted: true })).total,
        0,
    );
}

export function defineGroupExpenseScenarios(label: string, createBackend: () => Promise<ContractBackend>): void {
    async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
        const backend = await createBackend();
        try {
            await body(backend.repos);
        } finally {
            await backend.dispose();
        }
    }

    void test(`${label}: un reparto 50/50 guarda el gasto con sus participaciones y el balance deja deudor a quien no pagó`, () =>
        withBackend(async (repos) => {
            const created = await creator(repos).execute(input({ notes: "  de noviembre  " }));
            assert.equal(created.expense.amount.amountInCents, 100_000);
            assert.equal(created.expense.notes, "de noviembre");
            assert.equal(created.participations.length, 2);

            const stored = await repos.expenseRepository.findById(created.expense.id);
            assert.equal(stored?.paidBy, DEMO_USER_ID);
            assert.equal(stored.categoryId, FIXTURE_CATEGORY_ID);
            const shares = await repos.expenseParticipationRepository.findByExpense(created.expense.id);
            assert.deepEqual(
                shares.map((share) => [share.userId, share.amount.amountInCents]),
                [
                    [DEMO_USER_ID, 50_000],
                    [OTHER_USER_ID, 50_000],
                ],
            );

            const result = await balance(repos).execute(DEMO_GROUP_ID);
            assert.deepEqual(result.nets, [
                { userId: DEMO_USER_ID, net: 50_000 },
                { userId: OTHER_USER_ID, net: -50_000 },
            ]);
            assert.deepEqual(result.payments, [
                { debtorId: OTHER_USER_ID, creditorId: DEMO_USER_ID, amountInCents: 50_000 },
            ]);
        }));

    void test(`${label}: el balance suma varios gastos de pagadores distintos`, () =>
        withBackend(async (repos) => {
            await creator(repos).execute(input({ date: new Date("2026-05-10T12:00:00.000Z") }));
            await creator(repos).execute(
                input({
                    paidBy: OTHER_USER_ID,
                    amountInCents: 30_000,
                    date: new Date("2026-05-11T12:00:00.000Z"),
                    split: [
                        { userId: DEMO_USER_ID, amountInCents: 10_000 },
                        { userId: OTHER_USER_ID, amountInCents: 20_000 },
                    ],
                }),
            );
            const result = await balance(repos).execute(DEMO_GROUP_ID);
            assert.deepEqual(result.nets, [
                { userId: DEMO_USER_ID, net: 40_000 },
                { userId: OTHER_USER_ID, net: -40_000 },
            ]);
            assert.deepEqual(result.payments, [
                { debtorId: OTHER_USER_ID, creditorId: DEMO_USER_ID, amountInCents: 40_000 },
            ]);
        }));

    void test(`${label}: un reparto que no suma el monto lanza ExpenseSplitMismatchError y no guarda nada`, () =>
        withBackend(async (repos) => {
            await assert.rejects(
                creator(repos).execute(
                    input({
                        amountInCents: 10_000,
                        split: [
                            { userId: DEMO_USER_ID, amountInCents: 4_000 },
                            { userId: OTHER_USER_ID, amountInCents: 4_000 },
                        ],
                    }),
                ),
                ExpenseSplitMismatchError,
            );
            await assertNothingStored(repos);
        }));

    void test(`${label}: una parte negativa que sí suma el total lanza InvalidExpenseError y no guarda nada`, () =>
        withBackend(async (repos) => {
            await assert.rejects(
                creator(repos).execute(
                    input({
                        amountInCents: 10_000,
                        split: [
                            { userId: DEMO_USER_ID, amountInCents: 15_000 },
                            { userId: OTHER_USER_ID, amountInCents: -5_000 },
                        ],
                    }),
                ),
                InvalidExpenseError,
            );
            await assertNothingStored(repos);
        }));

    void test(`${label}: un monto cero, negativo o no entero lanza InvalidExpenseError y no guarda nada`, () =>
        withBackend(async (repos) => {
            for (const amountInCents of [0, -100, 10.5]) {
                await assert.rejects(
                    creator(repos).execute(
                        input({ amountInCents, split: [{ userId: DEMO_USER_ID, amountInCents: 0 }] }),
                    ),
                    InvalidExpenseError,
                    String(amountInCents),
                );
            }
            await assertNothingStored(repos);
        }));

    void test(`${label}: un participante repetido o un reparto vacío lanza InvalidExpenseError`, () =>
        withBackend(async (repos) => {
            await assert.rejects(
                creator(repos).execute(
                    input({
                        amountInCents: 10_000,
                        split: [
                            { userId: OTHER_USER_ID, amountInCents: 5_000 },
                            { userId: OTHER_USER_ID, amountInCents: 5_000 },
                        ],
                    }),
                ),
                InvalidExpenseError,
            );
            await assert.rejects(creator(repos).execute(input({ split: [] })), InvalidExpenseError);
            await assertNothingStored(repos);
        }));

    void test(`${label}: si falla la segunda participación no queda ni el gasto ni la primera`, () =>
        withBackend(async (repos) => {
            let saves = 0;
            const failing = {
                ...repos.expenseParticipationRepository,
                save: async (participation: ExpenseParticipation) => {
                    saves += 1;
                    if (saves === 2) throw new Error("segunda participación");
                    await repos.expenseParticipationRepository.save(participation);
                },
            };
            const useCase = new CreateExpense(
                repos.expenseRepository,
                failing,
                new CrossBalanceLedger(repos.crossBalanceRepository),
                repos.unitOfWork,
            );
            await assert.rejects(useCase.execute(input()), /segunda participación/);
            assert.equal(saves, 2);
            await assertNothingStored(repos);
        }));

    void test(`${label}: el libro mayor ordena por fecha descendente e incluye pagador y participantes`, () =>
        withBackend(async (repos) => {
            const older = await creator(repos).execute(input({ date: new Date("2026-05-01T10:00:00.000Z") }));
            const newer = await creator(repos).execute(
                input({
                    description: "Luz",
                    amountInCents: 6_000,
                    date: new Date("2026-05-20T10:00:00.000Z"),
                    paidBy: OTHER_USER_ID,
                    split: [{ userId: DEMO_USER_ID, amountInCents: 6_000 }],
                }),
            );
            const ledger = await new GetGroupLedger(
                repos.expenseRepository,
                repos.expenseParticipationRepository,
                noLoans,
            ).execute(DEMO_GROUP_ID);
            assert.deepEqual(
                ledger.map((entry) => [entry.type, entry.id, entry.description, entry.amountInCents]),
                [
                    ["expense", newer.expense.id, "Luz", 6_000],
                    ["expense", older.expense.id, "Renta", 100_000],
                ],
            );
            assert.deepEqual(ledger[0].involvedUserIds, [OTHER_USER_ID, DEMO_USER_ID]);
            assert.deepEqual(ledger[1].involvedUserIds, [DEMO_USER_ID, DEMO_USER_ID, OTHER_USER_ID]);
        }));

    void test(`${label}: el reporte mensual suma pagado y debido por persona y respeta el borde exacto del mes`, () =>
        withBackend(async (repos) => {
            const monthStart = new Date("2026-05-01T06:00:00Z");
            const nextMonthStart = new Date("2026-06-01T06:00:00Z");
            const lastMoment = new Date(nextMonthStart.getTime() - 500);
            await creator(repos).execute(
                input({
                    amountInCents: 100,
                    date: new Date(monthStart.getTime() - 1),
                    split: [{ userId: DEMO_USER_ID, amountInCents: 100 }],
                }),
            );
            await creator(repos).execute(
                input({
                    amountInCents: 200,
                    date: monthStart,
                    split: [
                        { userId: DEMO_USER_ID, amountInCents: 150 },
                        { userId: OTHER_USER_ID, amountInCents: 50 },
                    ],
                }),
            );
            await creator(repos).execute(
                input({
                    paidBy: OTHER_USER_ID,
                    amountInCents: 1_000,
                    date: lastMoment,
                    split: [
                        { userId: DEMO_USER_ID, amountInCents: 400 },
                        { userId: OTHER_USER_ID, amountInCents: 600 },
                    ],
                }),
            );
            await creator(repos).execute(
                input({
                    amountInCents: 100,
                    date: nextMonthStart,
                    split: [{ userId: DEMO_USER_ID, amountInCents: 100 }],
                }),
            );

            const report = await monthlyReport(repos, 5);
            assert.deepEqual(
                report.byPerson,
                [
                    { userId: DEMO_USER_ID, paidInCents: 200, owedInCents: 550 },
                    { userId: OTHER_USER_ID, paidInCents: 1_000, owedInCents: 650 },
                ].sort((a, b) => (a.userId < b.userId ? -1 : 1)),
            );
            assert.equal(report.month, "2026-05");
            assert.equal(report.totalExpensesInCents, 0);
        }));

    void test(`${label}: un gasto o una participación eliminados no entran en balance, libro mayor ni reporte`, () =>
        withBackend(async (repos) => {
            const date = new Date(2026, 4, 15);
            const kept = await creator(repos).execute(input({ date }));
            const removedExpense = await creator(repos).execute(
                input({
                    amountInCents: 30_000,
                    date,
                    split: [
                        { userId: DEMO_USER_ID, amountInCents: 10_000 },
                        { userId: OTHER_USER_ID, amountInCents: 20_000 },
                    ],
                }),
            );
            const at = new Date();
            await repos.unitOfWork.run(async () => {
                await repos.expenseParticipationRepository.softDeleteByExpense(removedExpense.expense.id, at);
                await repos.expenseRepository.softDelete(removedExpense.expense.id, at);
            });

            const nets = (await balance(repos).execute(DEMO_GROUP_ID)).nets;
            assert.deepEqual(nets, [
                { userId: DEMO_USER_ID, net: 50_000 },
                { userId: OTHER_USER_ID, net: -50_000 },
            ]);

            const ledger = await new GetGroupLedger(
                repos.expenseRepository,
                repos.expenseParticipationRepository,
                noLoans,
            ).execute(DEMO_GROUP_ID);
            assert.deepEqual(
                ledger.map((entry) => entry.id),
                [kept.expense.id],
            );

            const otherShare = kept.participations.find((share) => share.userId === OTHER_USER_ID);
            assert.ok(otherShare);
            await repos.expenseParticipationRepository.softDelete(otherShare.id, new Date());
            const afterShare = await balance(repos).execute(DEMO_GROUP_ID);
            assert.deepEqual(afterShare.nets, [{ userId: DEMO_USER_ID, net: 0 }]);

            const report = await monthlyReport(repos, 5);
            assert.deepEqual(report.byPerson, [{ userId: DEMO_USER_ID, paidInCents: 100_000, owedInCents: 100_000 }]);
        }));

    void test(`${label}: un grupo sin gastos devuelve balance, libro mayor y reporte vacíos`, () =>
        withBackend(async (repos) => {
            assert.deepEqual(await balance(repos).execute(DEMO_GROUP_ID), { nets: [], payments: [] });
            const ledger = await new GetGroupLedger(
                repos.expenseRepository,
                repos.expenseParticipationRepository,
                noLoans,
            ).execute(DEMO_GROUP_ID);
            assert.deepEqual(ledger, []);
            const report = await monthlyReport(repos, 5);
            assert.deepEqual(report.byPerson, []);
        }));

    void test(`${label}: nextFolio parte de 1, suma uno al máximo, cuenta los borrados y es independiente por hogar`, () =>
        withBackend(async (repos) => {
            const otherGroup = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
            assert.equal(await repos.expenseRepository.nextFolio(DEMO_GROUP_ID), 1);
            const first = await creator(repos).execute(input());
            const second = await creator(repos).execute(input());
            const third = await creator(repos).execute(input());
            assert.deepEqual(
                [first, second, third].map((created) => created.expense.folio),
                [1, 2, 3],
            );
            assert.equal(await repos.expenseRepository.nextFolio(DEMO_GROUP_ID), 4);
            assert.equal(await repos.expenseRepository.nextFolio(otherGroup), 1);

            await repos.expenseRepository.softDelete(third.expense.id, new Date());
            assert.equal(await repos.expenseRepository.nextFolio(DEMO_GROUP_ID), 4);
            const fourth = await creator(repos).execute(input());
            assert.equal(fourth.expense.folio, 4);
        }));

    void test(`${label}: guardar una edición no altera el folio`, () =>
        withBackend(async (repos) => {
            const created = await creator(repos).execute(input());
            await creator(repos).execute(input());
            const stored = await repos.expenseRepository.findById(created.expense.id);
            assert.ok(stored);
            await repos.expenseRepository.save(stored.with({ description: "Editado", amountInCents: 100_000 }));
            const reread = await repos.expenseRepository.findById(created.expense.id);
            assert.equal(reread?.folio, 1);
            assert.equal(reread.description, "Editado");
            assert.equal(await repos.expenseRepository.nextFolio(DEMO_GROUP_ID), 3);
        }));

    void test(`${label}: un alta fallida a mitad de la transacción no consume el folio`, () =>
        withBackend(async (repos) => {
            let failNext = true;
            const flaky = {
                ...repos.expenseParticipationRepository,
                save: async (participation: ExpenseParticipation) => {
                    if (failNext) throw new Error("falla de participación");
                    await repos.expenseParticipationRepository.save(participation);
                },
            };
            const failing = new CreateExpense(
                repos.expenseRepository,
                flaky,
                new CrossBalanceLedger(repos.crossBalanceRepository),
                repos.unitOfWork,
            );
            await assert.rejects(failing.execute(input()), /falla de participación/);
            assert.equal(await repos.expenseRepository.nextFolio(DEMO_GROUP_ID), 1);
            failNext = false;
            const ok = await failing.execute(input());
            assert.equal(ok.expense.folio, 1);
        }));
}
