import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { IReportDataRepository } from "../../../domain/repositories/report-data-repository.js";
import { AccountType } from "../../../domain/enums.js";
import type { ComputePool, ComputeOutput } from "../../compute-pool.js";
import { authorizeReportAccess } from "../../guards/authorize-report-access.js";
import { netsFromCrossBalances } from "../../net-balances.js";
import { passThroughReportCache } from "../../report-cache.js";
import type { ReportCache } from "../../report-cache.js";
import { MAX_REPORT_FACTS } from "../../report-period.js";
import type { ReportPeriod } from "../../report-period.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { BalanceReport, PersonalBalanceReport } from "./report-types.js";
import { assertWithinFactLimit, factLimit } from "./report-support.js";

export interface GetBalanceReportDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    reportData: IReportDataRepository;
    crossBalances: ICrossBalanceRepository;
    accounts: IAccountRepository;
    installments: IInstallmentPurchaseRepository;
    debts?: Pick<IPersonalDebtRepository, "findActiveByCreditor">;
    householdDebts?: Pick<IHouseholdDebtRepository, "aggregates">;
    computePool: ComputePool;
    reportCache?: ReportCache;
    maxFacts?: number;
    now?: () => Date;
}

type HouseholdSnapshot = ComputeOutput<"reports.household-balance"> & {
    openDebtsInCents: number;
    disputedDebtsInCents: number;
};

interface Receivable {
    receivableInCents: number;
    receivableDueNowInCents: number;
    cashLoanReceivableInCents: number;
}

export class GetBalanceReport {
    private readonly reportCache: ReportCache;
    private readonly maxFacts: number;
    private readonly now: () => Date;

    constructor(private readonly deps: GetBalanceReportDependencies) {
        this.reportCache = deps.reportCache ?? passThroughReportCache;
        this.maxFacts = deps.maxFacts ?? MAX_REPORT_FACTS;
        this.now = deps.now ?? (() => new Date());
    }

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
    }): Promise<BalanceReport> {
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        const [household, personal] = await Promise.all([
            this.cachedHousehold(group.id, input.period),
            this.personal(input.context.ownerUserId),
        ]);
        return { ...this.assemble(group.id, household, input.period), personal };
    }

    // Sin leer cuentas ni compras a plazos del solicitante: para consumidores que solo necesitan el hogar.
    async executeHousehold(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
    }): Promise<Omit<BalanceReport, "personal">> {
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        return this.assemble(group.id, await this.cachedHousehold(group.id, input.period), input.period);
    }

    // Sin hogar ni caché: las cifras propias se leen siempre al momento.
    async executePersonal(input: { context: AuthenticatedContext }): Promise<PersonalBalanceReport> {
        return { asOf: this.now(), personal: await this.personal(input.context.ownerUserId) };
    }

    private cachedHousehold(groupId: string, period: ReportPeriod): Promise<HouseholdSnapshot> {
        return this.reportCache.read({ groupId, report: "balance-household", period }, () =>
            this.household(groupId, period),
        );
    }

    private assemble(
        groupId: string,
        household: HouseholdSnapshot,
        period: ReportPeriod,
    ): Omit<BalanceReport, "personal"> {
        return {
            groupId,
            asOf: this.now(),
            period: { from: period.from, to: period.to, ...household.period },
            household: {
                members: household.members,
                totalOwedInCents: household.totalOwedInCents,
                openDebtsInCents: household.openDebtsInCents,
                disputedDebtsInCents: household.disputedDebtsInCents,
            },
        };
    }

    private async household(groupId: string, period: ReportPeriod): Promise<HouseholdSnapshot> {
        const [rows, members, facts, debtTotals] = await Promise.all([
            this.deps.crossBalances.findByGroup(groupId),
            this.deps.memberships.findByGroup(groupId),
            this.deps.reportData.expenseFacts(groupId, period, factLimit(this.maxFacts)),
            this.deps.householdDebts?.aggregates(groupId) ?? { openInCents: 0, disputedInCents: 0 },
        ]);
        assertWithinFactLimit(facts, this.maxFacts);
        const nets = netsFromCrossBalances(
            rows,
            members.map((member) => member.userId),
        );
        const balance = await this.deps.computePool.run("reports.household-balance", {
            expenses: facts.map((fact) => ({ amountInCents: fact.amountInCents })),
            nets: nets.map(({ userId, net }) => ({ userId, netInCents: net })),
        });
        return {
            ...balance,
            openDebtsInCents: debtTotals.openInCents,
            disputedDebtsInCents: debtTotals.disputedInCents,
        };
    }

    // Solo las cuentas del solicitante, también para administradores: el balance personal nunca cruza usuarios.
    private async personal(userId: string): Promise<ComputeOutput<"reports.personal-balance"> & Receivable> {
        const accounts = await this.deps.accounts.findByUser(userId);
        let installmentDebtInCents = 0;
        for (const account of accounts) {
            if (account.type !== AccountType.CREDIT) continue;
            for (const purchase of await this.deps.installments.findByAccount(account.id)) {
                if (purchase.isActive) installmentDebtInCents += purchase.remainingDebt.amountInCents;
            }
        }
        const receivable = await this.receivable(userId);
        const balance = await this.deps.computePool.run("reports.personal-balance", {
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
        // Aditivo: "por cobrar" no entra en el patrimonio neto, que conserva su fórmula.
        return { ...balance, ...receivable };
    }

    private async receivable(userId: string): Promise<Receivable> {
        const totals = { receivableInCents: 0, receivableDueNowInCents: 0, cashLoanReceivableInCents: 0 };
        if (!this.deps.debts) return totals;
        for (const debt of await this.deps.debts.findActiveByCreditor(userId)) {
            totals.receivableInCents += debt.remainingInCents;
            totals.receivableDueNowInCents += debt.dueNowInCents;
            if (debt.isCashLoan) totals.cashLoanReceivableInCents += debt.remainingInCents;
        }
        return totals;
    }
}
