import { AccountType, MovementCategory, MovementType } from "../../../domain/enums.js";
import { DomainValidationError } from "../../../domain/errors.js";
import type { MonthlyMovementFact } from "../../../domain/repositories/report-data-repository.js";

export interface MonthlyAccount {
    id: string;
    name: string;
    type: AccountType;
}

export interface MonthlyAggregation {
    totalIncomeInCents: number;
    totalExpensesInCents: number;
    byCategory: { category: MovementCategory; totalInCents: number }[];
    reimbursementsInCents: number;
    cashLoansInCents: number;
    loanRepaymentsInCents: number;
    byAccount: {
        accountId: string;
        name: string;
        type: AccountType;
        incomeInCents: number;
        expensesInCents: number;
        reimbursementsInCents: number;
        cashLoansInCents: number;
        loanRepaymentsInCents: number;
    }[];
    cardPayments: { accountId: string; name: string; totalInCents: number; count: number }[];
    cardCharges: Map<string, number>;
}

interface AccountTotals {
    account: MonthlyAccount;
    incomeInCents: number;
    expensesInCents: number;
    reimbursementsInCents: number;
    cashLoansInCents: number;
    loanRepaymentsInCents: number;
}

function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function safe(total: number): number {
    if (!Number.isSafeInteger(total)) throw new DomainValidationError("report totals exceed the safe integer range");
    return total;
}

// Una transferencia nunca entra a ingresos ni gastos; solo cuenta como abono si su destino es una tarjeta propia.
export function aggregateMonthly(input: {
    accounts: readonly MonthlyAccount[];
    facts: readonly MonthlyMovementFact[];
}): MonthlyAggregation {
    const owned = new Map(input.accounts.map((account) => [account.id, account]));
    let totalIncomeInCents = 0;
    let totalExpensesInCents = 0;
    let reimbursementsInCents = 0;
    let cashLoansInCents = 0;
    let loanRepaymentsInCents = 0;
    const categories = new Map<MovementCategory, number>();
    const perAccount = new Map<string, AccountTotals>();
    const payments = new Map<string, { name: string; totalInCents: number; count: number }>();
    const cardCharges = new Map<string, number>();

    const accountTotals = (account: MonthlyAccount) => {
        let totals = perAccount.get(account.id);
        if (!totals) {
            totals = {
                account,
                incomeInCents: 0,
                expensesInCents: 0,
                reimbursementsInCents: 0,
                cashLoansInCents: 0,
                loanRepaymentsInCents: 0,
            };
            perAccount.set(account.id, totals);
        }
        return totals;
    };

    for (const fact of input.facts) {
        const amount = fact.amountInCents;
        if (fact.type === MovementType.TRANSFER) {
            const destination = fact.destinationAccountId === null ? undefined : owned.get(fact.destinationAccountId);
            if (destination?.type !== AccountType.CREDIT) continue;
            const payment = payments.get(destination.id) ?? { name: destination.name, totalInCents: 0, count: 0 };
            payment.totalInCents = safe(payment.totalInCents + amount);
            payment.count += 1;
            payments.set(destination.id, payment);
            continue;
        }
        const account = owned.get(fact.accountId);
        if (!account) continue;
        const totals = accountTotals(account);
        if (fact.type === MovementType.INCOME) {
            // Los cobros de deudas no son ingresos: el reembolso de un gasto y la devolución de un préstamo van aparte.
            if (fact.reimbursementKind === "EXPENSE") {
                reimbursementsInCents = safe(reimbursementsInCents + amount);
                totals.reimbursementsInCents = safe(totals.reimbursementsInCents + amount);
            } else if (fact.reimbursementKind === "CASH_LOAN") {
                loanRepaymentsInCents = safe(loanRepaymentsInCents + amount);
                totals.loanRepaymentsInCents = safe(totals.loanRepaymentsInCents + amount);
            } else {
                totalIncomeInCents = safe(totalIncomeInCents + amount);
                totals.incomeInCents = safe(totals.incomeInCents + amount);
            }
        } else if (fact.cashLoan) {
            // Prestar efectivo no es gastar: sale de la caja pero no de gastos ni de categorías.
            cashLoansInCents = safe(cashLoansInCents + amount);
            totals.cashLoansInCents = safe(totals.cashLoansInCents + amount);
        } else {
            totalExpensesInCents = safe(totalExpensesInCents + amount);
            totals.expensesInCents = safe(totals.expensesInCents + amount);
            const category = fact.category ?? MovementCategory.OTHER;
            categories.set(category, safe((categories.get(category) ?? 0) + amount));
            if (account.type === AccountType.CREDIT) {
                cardCharges.set(account.id, safe((cardCharges.get(account.id) ?? 0) + amount));
            }
        }
    }

    return {
        totalIncomeInCents,
        totalExpensesInCents,
        reimbursementsInCents,
        cashLoansInCents,
        loanRepaymentsInCents,
        byCategory: [...categories]
            .map(([category, totalInCents]) => ({ category, totalInCents }))
            .filter((row) => row.totalInCents > 0)
            .sort((a, b) => b.totalInCents - a.totalInCents || compare(a.category, b.category)),
        byAccount: [...perAccount.values()]
            .filter(
                (row) =>
                    row.incomeInCents > 0 ||
                    row.expensesInCents > 0 ||
                    row.reimbursementsInCents > 0 ||
                    row.cashLoansInCents > 0 ||
                    row.loanRepaymentsInCents > 0,
            )
            .map(({ account, ...amounts }) => ({
                accountId: account.id,
                name: account.name,
                type: account.type,
                ...amounts,
            }))
            .sort((a, b) => compare(a.name, b.name) || compare(a.accountId, b.accountId)),
        cardPayments: [...payments]
            .map(([accountId, payment]) => ({ accountId, ...payment }))
            .sort((a, b) => compare(a.name, b.name) || compare(a.accountId, b.accountId)),
        cardCharges,
    };
}
