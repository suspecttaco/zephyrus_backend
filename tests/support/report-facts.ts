import { randomUUID } from "node:crypto";
import { Account } from "../../src/domain/entities/account.js";
import { Budget } from "../../src/domain/entities/budget.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import type { MovementCategory } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID } from "../contracts/fixtures.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { testFolio } from "./folio.js";

export const REPORT_RANGE = { from: new Date("2026-11-01T06:00:00Z"), to: new Date("2026-12-01T06:00:00Z") };
export const INSIDE = new Date("2026-11-10T12:00:00Z");

type Repos = Pick<
    ContractRepositories,
    | "expenseRepository"
    | "expenseParticipationRepository"
    | "accountRepository"
    | "movementRepository"
    | "budgetRepository"
    | "installmentPurchaseRepository"
>;

export async function addExpense(
    repos: Pick<Repos, "expenseRepository">,
    props: {
        groupId?: string;
        categoryId?: string;
        amountInCents: number;
        date?: Date;
        paidBy?: string;
        deleted?: boolean;
    },
): Promise<Expense> {
    const expense = Expense.create({
        id: randomUUID(),
        groupId: props.groupId ?? DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: props.paidBy ?? DEMO_USER_ID,
        categoryId: props.categoryId ?? FIXTURE_CATEGORY_ID,
        description: "gasto",
        amountInCents: props.amountInCents,
        date: props.date ?? INSIDE,
    });
    await repos.expenseRepository.save(expense);
    if (props.deleted) await repos.expenseRepository.softDelete(expense.id, new Date());
    return expense;
}

export async function addShare(
    repos: Pick<Repos, "expenseParticipationRepository">,
    expenseId: string,
    userId: string,
    amountInCents: number,
): Promise<ExpenseParticipation> {
    const share = ExpenseParticipation.create({ id: randomUUID(), expenseId, userId, amountInCents });
    await repos.expenseParticipationRepository.save(share);
    return share;
}

export async function addAccount(
    repos: Pick<Repos, "accountRepository">,
    props: {
        userId?: string;
        name?: string;
        type?: AccountType;
        balanceInCents?: number;
        creditLimitInCents?: number;
    } = {},
): Promise<Account> {
    const type = props.type ?? AccountType.DEBIT;
    const account = Account.create({
        id: randomUUID(),
        userId: props.userId ?? DEMO_USER_ID,
        name: props.name ?? "Cuenta",
        type,
        creditLimitInCents: type === AccountType.CREDIT ? (props.creditLimitInCents ?? 100_000) : undefined,
    });
    if (props.balanceInCents) {
        account.applyMovement(
            type === AccountType.CREDIT ? MovementType.EXPENSE : MovementType.INCOME,
            Money.fromCents(props.balanceInCents),
        );
    }
    await repos.accountRepository.save(account);
    return account;
}

export async function addMovement(
    repos: Pick<Repos, "movementRepository">,
    accountId: string,
    props: {
        type?: MovementType;
        amountInCents: number;
        date?: Date;
        category?: MovementCategory | null;
        to?: string;
    },
): Promise<void> {
    await repos.movementRepository.save(
        Movement.create({
            id: randomUUID(),
            accountId,
            destinationAccountId: props.to ?? null,
            type: props.type ?? MovementType.EXPENSE,
            amountInCents: props.amountInCents,
            category: props.category ?? null,
            description: "mov",
            date: props.date ?? INSIDE,
        }),
    );
}

export async function addBudget(
    repos: Pick<Repos, "budgetRepository">,
    props: { categoryId?: string; limitAmountInCents: number; periodStart?: Date; periodEnd?: Date; groupId?: string },
): Promise<Budget> {
    const budget = Budget.create({
        id: randomUUID(),
        groupId: props.groupId ?? DEMO_GROUP_ID,
        categoryId: props.categoryId ?? FIXTURE_CATEGORY_ID,
        limitAmountInCents: props.limitAmountInCents,
        periodStart: props.periodStart ?? REPORT_RANGE.from,
        periodEnd: props.periodEnd ?? REPORT_RANGE.to,
        createdBy: DEMO_USER_ID,
    });
    await repos.budgetRepository.save(budget);
    return budget;
}

export async function addInstallment(
    repos: Pick<Repos, "installmentPurchaseRepository">,
    accountId: string,
    props: { monthlyPaymentInCents: number; totalInstallments: number },
): Promise<InstallmentPurchase> {
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: "msi",
        totalAmountInCents: props.monthlyPaymentInCents * props.totalInstallments,
        totalInstallments: props.totalInstallments,
        monthlyPaymentInCents: props.monthlyPaymentInCents,
    });
    await repos.installmentPurchaseRepository.save(purchase);
    return purchase;
}
