import { AccountType } from "../../../domain/enums.js";
import { DomainValidationError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IReportDataRepository } from "../../../domain/repositories/report-data-repository.js";
import { predefinedCategoriesOnly, type CategoryResolver } from "../../category-resolver.js";
import { authorizeReportAccess } from "../../guards/authorize-report-access.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { monthOf, monthRange } from "../../month-range.js";
import type { MonthFilter } from "../../month-range.js";
import { MAX_REPORT_FACTS } from "../../report-period.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { aggregateMonthly } from "./monthly-aggregation.js";
import type { MonthlyAggregation } from "./monthly-aggregation.js";
import type { PersonShare } from "./person-shares.js";
import { personShares } from "./person-shares.js";
import { assertWithinFactLimit, factLimit } from "./report-support.js";

export interface MonthlyReport {
    month: string;
    from: Date;
    to: Date;
    timeZone: string;
    totalIncomeInCents: number;
    totalExpensesInCents: number;
    netInCents: number;
    reimbursementsInCents: number;
    cashLoansInCents: number;
    loanRepaymentsInCents: number;
    netAfterReimbursementsInCents: number;
    netCashInCents: number;
    byCategory: { category: string; categoryName: string; totalInCents: number }[];
    byAccount: MonthlyAggregation["byAccount"];
    byPerson: PersonShare[];
    cardPayments: {
        totalInCents: number;
        payments: { accountId: string; name: string; totalInCents: number; count: number }[];
    };
    cards: {
        accountId: string;
        name: string;
        chargesInCents: number;
        paymentsInCents: number;
        balanceInCents: number;
        creditLimitInCents: number | null;
        installmentDebtInCents: number;
        totalDebtInCents: number;
    }[];
}

export interface GetMonthlyReportDependencies {
    accounts: IAccountRepository;
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    reportData: IReportDataRepository;
    installmentPurchases: IInstallmentPurchaseRepository;
    maxFacts?: number;
    now?: () => Date;
    zones?: TimeZoneResolver;
    categories?: CategoryResolver;
}

function safeSum(values: number[]): number {
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!Number.isSafeInteger(total)) throw new DomainValidationError("report totals exceed the safe integer range");
    return total;
}

function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export class GetMonthlyReport {
    private readonly maxFacts: number;

    constructor(private readonly deps: GetMonthlyReportDependencies) {
        this.maxFacts = deps.maxFacts ?? MAX_REPORT_FACTS;
    }

    // Solo cuentas propias, también para administradores y lectores globales; `groupId` solo añade `byPerson`.
    async execute(input: {
        context: AuthenticatedContext;
        month?: MonthFilter;
        groupId?: string;
    }): Promise<MonthlyReport> {
        const now = (this.deps.now ?? (() => new Date()))();
        const zone = await (this.deps.zones ?? fixedTimeZoneResolver()).forUser(input.context.ownerUserId);
        const range = monthRange(input.month ?? monthOf(now, zone), now, zone);
        const group = input.groupId
            ? (await authorizeReportAccess(this.deps, input.context, input.groupId)).group
            : null;

        const accounts = await this.deps.accounts.findByUser(input.context.ownerUserId);
        const facts = await this.deps.reportData.monthlyMovementFacts(
            accounts.map((account) => account.id),
            range,
            factLimit(this.maxFacts),
        );
        assertWithinFactLimit(facts, this.maxFacts);
        const totals = aggregateMonthly({ accounts, facts });

        const cardAccounts = accounts.filter((account) => account.type === AccountType.CREDIT);
        const purchases = await this.deps.installmentPurchases.findActiveByAccounts(cardAccounts.map((a) => a.id));
        const installmentDebt = new Map<string, number[]>();
        for (const purchase of purchases) {
            const debts = installmentDebt.get(purchase.accountId) ?? [];
            debts.push(purchase.remainingDebt.amountInCents);
            installmentDebt.set(purchase.accountId, debts);
        }
        const paymentsByCard = new Map(totals.cardPayments.map((payment) => [payment.accountId, payment]));

        const cards = cardAccounts
            .map((account) => {
                const balanceInCents = account.currentBalance.amountInCents;
                const installmentDebtInCents = safeSum(installmentDebt.get(account.id) ?? []);
                return {
                    accountId: account.id,
                    name: account.name,
                    chargesInCents: totals.cardCharges.get(account.id) ?? 0,
                    paymentsInCents: paymentsByCard.get(account.id)?.totalInCents ?? 0,
                    balanceInCents,
                    creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
                    installmentDebtInCents,
                    totalDebtInCents: safeSum([Math.max(balanceInCents, 0), installmentDebtInCents]),
                };
            })
            .sort((a, b) => compare(a.name, b.name) || compare(a.accountId, b.accountId));

        const netInCents = safeSum([totals.totalIncomeInCents, -totals.totalExpensesInCents]);
        const netAfterReimbursementsInCents = safeSum([netInCents, totals.reimbursementsInCents]);
        const { year, month } = monthOf(range.from, zone);
        return {
            month: `${String(year)}-${String(month).padStart(2, "0")}`,
            from: range.from,
            to: range.to,
            timeZone: zone,
            totalIncomeInCents: totals.totalIncomeInCents,
            totalExpensesInCents: totals.totalExpensesInCents,
            netInCents,
            reimbursementsInCents: totals.reimbursementsInCents,
            cashLoansInCents: totals.cashLoansInCents,
            loanRepaymentsInCents: totals.loanRepaymentsInCents,
            netAfterReimbursementsInCents,
            netCashInCents: safeSum([
                netAfterReimbursementsInCents,
                -totals.cashLoansInCents,
                totals.loanRepaymentsInCents,
            ]),
            byCategory: await this.named(input.context.ownerUserId, totals.byCategory),
            byAccount: totals.byAccount,
            byPerson: group ? await this.byPerson(group.id, range) : [],
            cardPayments: {
                totalInCents: safeSum(totals.cardPayments.map((payment) => payment.totalInCents)),
                payments: totals.cardPayments,
            },
            cards,
        };
    }

    private async named(userId: string, rows: MonthlyAggregation["byCategory"]): Promise<MonthlyReport["byCategory"]> {
        const names = await (this.deps.categories ?? predefinedCategoriesOnly).namesFor(
            { userId },
            rows.map((row) => row.category),
        );
        return rows.map(({ category, totalInCents }) => ({
            category,
            categoryName: names.get(category) ?? "Unknown",
            totalInCents,
        }));
    }

    private async byPerson(groupId: string, range: { from: Date; to: Date }): Promise<PersonShare[]> {
        const limit = factLimit(this.maxFacts);
        const [expenses, shares] = await Promise.all([
            this.deps.reportData.expenseFacts(groupId, range, limit),
            this.deps.reportData.shareFacts(groupId, range, limit),
        ]);
        assertWithinFactLimit(expenses, this.maxFacts);
        assertWithinFactLimit(shares, this.maxFacts);
        return personShares(expenses, shares);
    }
}
