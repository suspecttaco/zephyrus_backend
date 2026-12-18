import type { Account } from "../../../domain/entities/account.js";
import { owedOfAccount, type DebtIndex } from "../../../domain/own-vs-owed.js";
import { personalBalance } from "../../compute/reports/personal-balance.js";
import { safeSum } from "../../safe-sum.js";
import type { DashboardAccounts, DashboardAccountsByType } from "./dashboard-types.js";

const TYPE_ORDER = ["DEBIT", "CASH", "CREDIT"] as const;

// Reutiliza la función pura del reporte de balance: sin pool de cómputo ni caché, el dato es en vivo.
export function buildDashboardAccounts(
    accounts: readonly Account[],
    installmentDebtInCents: number,
    debts: DebtIndex,
    ownShareOfCard: ReadonlyMap<string, number>,
): DashboardAccounts {
    const balance = personalBalance({
        accounts: accounts.map((account) => ({
            id: account.id,
            name: account.name,
            type: account.type,
            balanceInCents: account.currentBalance.amountInCents,
            creditLimitInCents: account.creditLimit?.amountInCents ?? null,
            installmentReservedInCents: account.installmentReserved.amountInCents,
        })),
        installmentDebtInCents,
    });
    const byType: DashboardAccountsByType[] = [];
    for (const type of TYPE_ORDER) {
        const own = balance.accounts.filter((row) => row.type === type);
        if (own.length === 0) continue;
        byType.push({
            type,
            count: own.length,
            balanceInCents: safeSum(
                own.map((row) => (type === "CREDIT" ? (row.usedCreditInCents ?? 0) : row.balanceInCents)),
            ),
        });
    }
    safeSum([balance.assetsInCents]);
    safeSum([balance.creditUsedInCents]);
    safeSum([balance.netWorthInCents]);
    return {
        assetsInCents: balance.assetsInCents,
        creditUsedInCents: balance.creditUsedInCents,
        creditBalanceInFavorInCents: balance.creditBalanceInFavorInCents,
        creditLimitInCents: balance.creditLimitInCents,
        availableCreditInCents: balance.availableCreditInCents,
        creditUtilizationPercent: balance.creditUtilizationPercent,
        installmentDebtInCents: balance.installmentDebtInCents,
        netWorthInCents: balance.netWorthInCents,
        byType,
        items: balance.accounts.map((row) => ({
            id: row.id,
            name: row.name,
            type: row.type,
            balanceInCents: row.balanceInCents,
            creditLimitInCents: row.creditLimitInCents,
            usedCreditInCents: row.usedCreditInCents,
            availableCreditInCents: row.availableCreditInCents,
            owedToMeInCents: owedOfAccount(debts, row.id),
            ownShareInCents: ownShareOfCard.get(row.id) ?? null,
        })),
    };
}
