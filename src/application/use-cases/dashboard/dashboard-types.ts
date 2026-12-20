import type { MyShareConcept } from "../../../domain/my-share.js";
import type { AllMovementsResult } from "../list-all-movements.js";
import type { MovementTotalsView } from "../../movement-totals.js";

export const MAX_DASHBOARD_HOUSEHOLDS = 20;
export const MAX_UPCOMING_ITEMS = 50;
export const OVERDUE_LOOKBACK_DAYS = 30;

export const DASHBOARD_CONCEPTS = ["LOAN", "HOUSEHOLD_EXPENSE", "SETTLEMENT", "PERSONAL_DEBT"] as const;

export type DashboardConcept = MyShareConcept | "PERSONAL_DEBT";

export interface DashboardConceptTotals {
    concept: DashboardConcept;
    owedToMeInCents: number;
    iOweInCents: number;
    netInCents: number;
    lineCount: number;
}

export interface DashboardAccountItem {
    id: string;
    name: string;
    type: string;
    balanceInCents: number;
    creditLimitInCents: number | null;
    usedCreditInCents: number | null;
    availableCreditInCents: number | null;
    owedToMeInCents: number;
    ownShareInCents: number | null;
}

export interface DashboardAccountsByType {
    type: string;
    count: number;
    balanceInCents: number;
}

export interface DashboardAccounts {
    assetsInCents: number;
    creditUsedInCents: number;
    creditBalanceInFavorInCents: number;
    creditLimitInCents: number;
    availableCreditInCents: number;
    creditUtilizationPercent: number | null;
    installmentDebtInCents: number;
    netWorthInCents: number;
    byType: DashboardAccountsByType[];
    items: DashboardAccountItem[];
}

export interface DashboardCard {
    accountId: string;
    name: string;
    cutOffDay: number | null;
    nextCutOffDate: string | null;
    daysUntilCutOff: number | null;
    paymentDueDays: number | null;
    currentPaymentDueDate: string | null;
    nextPaymentDueDate: string | null;
    daysUntilPaymentDue: number | null;
    creditLimitInCents: number | null;
    usedCreditInCents: number;
    availableCreditInCents: number | null;
    installmentDebtInCents: number;
    totalDebtInCents: number;
    installmentsDueAtCutOffInCents: number;
    dueThisMonthInCents: number;
    owedToMeInCents: number;
    ownShareInCents: number;
    statementCutOffDate: string | null;
    statementDueDate: string | null;
    daysUntilStatementDue: number | null;
    statementBalanceInCents: number | null;
    statementPaidInCents: number | null;
    payableInCents: number | null;
    unbilledInCents: number | null;
}

export interface DashboardMember {
    userId: string;
    name: string | null;
    netInCents: number;
}

export interface DashboardHousehold {
    groupId: string;
    name: string;
    owedToMeInCents: number;
    iOweInCents: number;
    netInCents: number;
    members: DashboardMember[];
    byConcept: DashboardConceptTotals[];
}

export interface DashboardPerson {
    kind: "USER" | "CONTACT";
    id: string;
    name: string | null;
    owedToMeInCents: number;
    iOweInCents: number;
    netInCents: number;
    dueNowInCents: number | null;
    byConcept: DashboardConceptTotals[];
}

export type UpcomingKind = "CARD_PAYMENT" | "INSTALLMENT" | "RECURRING_PAYMENT" | "DEBT";

export interface UpcomingItem {
    kind: UpcomingKind;
    sourceId: string;
    accountId: string | null;
    accountName: string | null;
    description: string;
    dueDate: string | null;
    daysUntilDue: number | null;
    overdue: boolean;
    amountInCents: number;
    installmentNumber: number | null;
    totalInstallments: number | null;
}

export interface DashboardSummary {
    generatedAt: Date;
    today: string;
    month: string;
    accounts: DashboardAccounts;
    owes: {
        month: { month: string; cardsInCents: number; householdsInCents: number; totalInCents: number };
        cards: DashboardCard[];
        households: DashboardHousehold[];
        householdsTruncated: boolean;
        persons: DashboardPerson[];
    };
    owed: {
        totalInCents: number;
        householdsInCents: number;
        personalDebtsInCents: number;
        households: DashboardHousehold[];
        householdsTruncated: boolean;
        persons: DashboardPerson[];
    };
    netInCents: number;
    upcoming: { windowDays: number; items: UpcomingItem[]; truncated: boolean };
    recentMovements: AllMovementsResult;
    monthMovements: MovementTotalsView;
    reconciled: boolean;
}
