export interface PersonalAccountBalance {
    id: string;
    name: string;
    type: "DEBIT" | "CREDIT" | "CASH";
    balanceInCents: number;
    creditLimitInCents: number | null;
    installmentReservedInCents: number;
    usedCreditInCents: number | null;
    balanceInFavorInCents: number | null;
    availableCreditInCents: number | null;
}

export interface BalanceReport {
    groupId: string;
    asOf: Date;
    period: { from: Date; to: Date; expenseCount: number; expensesInCents: number };
    household: {
        members: { userId: string; netInCents: number }[];
        totalOwedInCents: number;
        // Saldo pendiente (ACTIVE y DISPUTED) de las deudas de gastos del hogar, sin identidad de las partes.
        openDebtsInCents: number;
        disputedDebtsInCents: number;
    };
    personal: {
        accounts: PersonalAccountBalance[];
        assetsInCents: number;
        creditUsedInCents: number;
        creditBalanceInFavorInCents: number;
        creditLimitInCents: number;
        availableCreditInCents: number;
        creditUtilizationPercent: number | null;
        installmentDebtInCents: number;
        netWorthInCents: number;
        receivableInCents: number;
        receivableDueNowInCents: number;
        cashLoanReceivableInCents: number;
    };
}

export interface DistributionReport {
    groupId: string;
    period: { from: Date; to: Date };
    household: {
        expenseCount: number;
        totalInCents: number;
        byCategory: {
            categoryId: string;
            categoryName: string;
            count: number;
            totalInCents: number;
            percent: number;
        }[];
        byPerson: { userId: string; paidInCents: number; owedInCents: number }[];
    };
    personal: {
        totalInCents: number;
        byAccount: { accountId: string; name: string; totalInCents: number; percent: number }[];
        byCategory: { category: string; categoryName: string; totalInCents: number; percent: number }[];
    };
}

export interface PersonalBalanceReport {
    asOf: Date;
    personal: BalanceReport["personal"];
}

export interface PersonalDistributionReport {
    period: { from: Date; to: Date };
    personal: DistributionReport["personal"];
}

export interface BudgetReportRow {
    budgetId: string;
    categoryId: string;
    categoryName: string;
    periodStart: Date;
    periodEnd: Date;
    limitInCents: number;
    consumedInCents: number;
    remainingInCents: number;
    deviationInCents: number;
    usedPercent: number;
    exceeded: boolean;
}

export interface BudgetReport {
    groupId: string;
    period: { from: Date; to: Date };
    rows: BudgetReportRow[];
    unbudgeted: { categoryId: string; categoryName: string; spentInCents: number }[];
    totals: { limitInCents: number; consumedInCents: number; deviationInCents: number; usedPercent: number | null };
}

export interface AnalyticsReport {
    groupId: string;
    asOf: Date;
    period: { from: Date; to: Date };
    series: {
        month: string;
        from: Date;
        to: Date;
        complete: boolean;
        expenseCount: number;
        totalInCents: number;
        averageExpenseInCents: number;
        changePercent: number | null;
    }[];
    summary: {
        expenseCount: number;
        totalInCents: number;
        monthsCounted: number;
        averageMonthlyInCents: number | null;
        medianMonthlyInCents: number | null;
        highestMonth: { month: string; totalInCents: number } | null;
        lowestMonth: { month: string; totalInCents: number } | null;
        expense: { averageInCents: number; p50InCents: number; p90InCents: number; maxInCents: number };
    };
    trend: {
        method: "linear-regression";
        points: number;
        direction: "up" | "down" | "flat" | "insufficient_data";
        slopeInCentsPerMonth: number | null;
        slopePercentOfMean: number | null;
    };
    members: {
        userId: string;
        paidInCents: number;
        owedInCents: number;
        balanceInCents: number;
        paidPercent: number;
        owedPercent: number;
        expenseCount: number;
        averageMonthlyPaidInCents: number | null;
        paidByMonthInCents: number[];
        owedByMonthInCents: number[];
    }[];
    debts: {
        nodes: { userId: string; netInCents: number }[];
        edges: { debtorId: string; creditorId: string; amountInCents: number }[];
        totalTransferInCents: number;
        transferCount: number;
        settled: boolean;
    };
}
