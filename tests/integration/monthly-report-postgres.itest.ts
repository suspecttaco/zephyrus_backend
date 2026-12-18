import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { GetAccountSummary } from "../../src/application/use-cases/get-account-summary.js";
import { GetMonthlyReport } from "../../src/application/use-cases/reports/get-monthly-report.js";
import type { MonthlyReport } from "../../src/application/use-cases/reports/get-monthly-report.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType, UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { addExpense, addShare } from "../support/report-facts.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

const ids = {
    debit: "10000000-0000-4000-8000-000000000001",
    cash: "10000000-0000-4000-8000-000000000002",
    card: "10000000-0000-4000-8000-000000000003",
    spareCard: "10000000-0000-4000-8000-000000000004",
    foreign: "10000000-0000-4000-8000-000000000005",
    active: "20000000-0000-4000-8000-000000000001",
    cancelled: "20000000-0000-4000-8000-000000000002",
};
const NOW = new Date("2026-11-24T18:00:00Z");
const CONTEXT = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };

async function seedScenario(repos: ContractRepositories): Promise<void> {
    const account = (id: string, userId: string, name: string, type: AccountType) =>
        Account.create({
            id,
            userId,
            name,
            type,
            creditLimitInCents: type === AccountType.CREDIT ? 500_000 : undefined,
            cutOffDay: type === AccountType.CREDIT ? 15 : undefined,
        });
    const accounts = [
        account(ids.debit, DEMO_USER_ID, "Nomina", AccountType.DEBIT),
        account(ids.cash, DEMO_USER_ID, "Efectivo", AccountType.CASH),
        account(ids.card, DEMO_USER_ID, "Visa", AccountType.CREDIT),
        account(ids.spareCard, DEMO_USER_ID, "Amex", AccountType.CREDIT),
        account(ids.foreign, OTHER_USER_ID, "Ajena", AccountType.DEBIT),
    ];
    for (const entry of accounts) await repos.accountRepository.save(entry);

    let sequence = 0;
    const move = async (
        accountId: string,
        type: MovementType,
        amountInCents: number,
        date: string,
        extra: { category?: MovementCategory; to?: string; purchase?: string } = {},
    ) => {
        sequence += 1;
        await repos.movementRepository.save(
            Movement.create({
                id: `30000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
                accountId,
                destinationAccountId: extra.to ?? null,
                type,
                amountInCents,
                category: extra.category ?? null,
                description: "mov",
                date: new Date(date),
                installmentPurchaseId: extra.purchase ?? null,
            }),
        );
    };

    await repos.installmentPurchaseRepository.save(
        InstallmentPurchase.create({
            id: ids.active,
            accountId: ids.card,
            description: "Laptop",
            totalAmountInCents: 12_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 1_000,
        }),
    );
    const cancelled = InstallmentPurchase.create({
        id: ids.cancelled,
        accountId: ids.card,
        description: "Tablet",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    cancelled.cancel();
    await repos.installmentPurchaseRepository.save(cancelled);

    await move(ids.debit, MovementType.INCOME, 50_000, "2026-11-01T06:00:00Z");
    await move(ids.debit, MovementType.EXPENSE, 1_200, "2026-11-05T15:00:00Z", {
        category: MovementCategory.GROCERIES,
    });
    await move(ids.debit, MovementType.EXPENSE, 300, "2026-11-06T15:00:00Z");
    await move(ids.cash, MovementType.EXPENSE, 150, "2026-11-07T15:00:00Z", { category: MovementCategory.GROCERIES });
    await move(ids.card, MovementType.EXPENSE, 4_000, "2026-11-08T15:00:00Z", {
        category: MovementCategory.ENTERTAINMENT,
    });
    await move(ids.card, MovementType.EXPENSE, 1_000, "2026-11-09T15:00:00Z", { purchase: ids.active });
    await move(ids.debit, MovementType.TRANSFER, 2_500, "2026-11-10T15:00:00Z", { to: ids.cash });
    await move(ids.debit, MovementType.TRANSFER, 1_000, "2026-11-11T15:00:00Z", { to: ids.card });
    await move(ids.cash, MovementType.TRANSFER, 400, "2026-11-12T15:00:00Z", { to: ids.card });
    await move(ids.debit, MovementType.EXPENSE, 7_000, "2026-10-31T23:59:59.999-06:00");
    await move(ids.debit, MovementType.EXPENSE, 5, "2026-12-01T05:59:59.500Z");
    await move(ids.debit, MovementType.EXPENSE, 9, "2026-12-01T06:00:00Z");
    await move(ids.foreign, MovementType.EXPENSE, 99_999, "2026-11-10T12:00:00Z");

    const card = await repos.accountRepository.findById(ids.card);
    assert.ok(card);
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(5_000));
    await repos.accountRepository.save(card);

    const expense = await addExpense(repos, {
        amountInCents: 3_000,
        paidBy: DEMO_USER_ID,
        date: new Date("2026-11-15T15:00:00Z"),
    });
    await addShare(repos, expense.id, DEMO_USER_ID, 1_000);
    await addShare(repos, expense.id, OTHER_USER_ID, 1_500);
}

function reportOn(repos: ContractRepositories) {
    return new GetMonthlyReport({
        accounts: repos.accountRepository,
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        reportData: repos.reportDataRepository,
        installmentPurchases: repos.installmentPurchaseRepository,
        now: () => NOW,
    });
}

const plain = (report: MonthlyReport): string => JSON.stringify(report);

void test("R15/R8: el reporte con PostgreSQL real coincide con el de memoria sobre los mismos datos", async () => {
    const postgres = (await createPostgresBackend(dataSource)).repos;
    const memory = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(memory);
    await seedScenario(postgres);
    await seedScenario(memory);

    const real = await reportOn(postgres).execute({ context: CONTEXT, groupId: DEMO_GROUP_ID });
    const expected = await reportOn(memory).execute({ context: CONTEXT, groupId: DEMO_GROUP_ID });
    assert.equal(plain(real), plain(expected));

    assert.equal(real.totalIncomeInCents, 50_000);
    assert.equal(real.totalExpensesInCents, 1_200 + 300 + 150 + 4_000 + 1_000 + 5);
    assert.deepEqual(
        real.byAccount.map((row) => [row.name, row.incomeInCents, row.expensesInCents]),
        [
            ["Efectivo", 0, 150],
            ["Nomina", 50_000, 1_505],
            ["Visa", 0, 5_000],
        ],
    );
    assert.deepEqual(
        real.cardPayments.payments.map((row) => [row.name, row.totalInCents, row.count]),
        [["Visa", 1_400, 2]],
    );
    assert.deepEqual(
        real.byPerson.map((row) => [row.userId, row.paidInCents, row.owedInCents]),
        [
            [DEMO_USER_ID, 3_000, 1_500],
            [OTHER_USER_ID, 0, 1_500],
        ].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    );

    const summary = new GetAccountSummary(
        postgres.accountRepository,
        postgres.installmentPurchaseRepository,
        postgres.personalDebtRepository,
    );
    for (const card of real.cards) {
        const expectedSummary = await summary.execute({ accountId: card.accountId, context: CONTEXT });
        assert.equal(card.balanceInCents, expectedSummary.balanceInCents, card.name);
        assert.equal(card.installmentDebtInCents, expectedSummary.installmentDebtInCents, card.name);
        assert.equal(card.totalDebtInCents, expectedSummary.totalDebtInCents, card.name);
    }
    const visa = real.cards.find((row) => row.accountId === ids.card);
    assert.deepEqual(
        visa && [visa.chargesInCents, visa.paymentsInCents, visa.installmentDebtInCents],
        [5_000, 1_400, 12_000],
    );
    const amex = real.cards.find((row) => row.accountId === ids.spareCard);
    assert.deepEqual(amex && [amex.chargesInCents, amex.paymentsInCents, amex.totalDebtInCents], [0, 0, 0]);
});

void test("R15/R12: el administrador global y el lector global no reciben datos de otro usuario sobre PostgreSQL", async () => {
    const postgres = (await createPostgresBackend(dataSource)).repos;
    await seedScenario(postgres);
    const report = reportOn(postgres);
    for (const role of [UserRole.HOUSEHOLD_ADMIN, UserRole.READER]) {
        const result = await report.execute({ context: { ownerUserId: OTHER_USER_ID, role } });
        assert.equal(result.totalExpensesInCents, 99_999);
        assert.deepEqual(
            result.byAccount.map((row) => row.accountId),
            [ids.foreign],
        );
        assert.deepEqual(result.cards, []);
    }
});
