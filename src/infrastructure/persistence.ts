import type { IHouseholdInvitationRepository } from "../domain/repositories/household-invitation-repository.js";
import type { UnitOfWork } from "../application/unit-of-work.js";
import { PersistenceUnavailableError } from "../domain/errors.js";
import type { IAccountRepository } from "../domain/repositories/account-repository.js";
import type { IAuditLogRepository } from "../domain/repositories/audit-log-repository.js";
import type { IDebtCollectionRepository } from "../domain/repositories/debt-collection-repository.js";
import type { IHouseholdDebtCollectionRepository } from "../domain/repositories/household-debt-collection-repository.js";
import type { IHouseholdDebtRepository } from "../domain/repositories/household-debt-repository.js";
import type { IPersonalDebtRepository } from "../domain/repositories/personal-debt-repository.js";
import type { IContactRepository } from "../domain/repositories/contact-repository.js";
import type { IFeedbackRepository } from "../domain/repositories/feedback-repository.js";
import type { IReleaseNoteRepository } from "../domain/repositories/release-note-repository.js";
import type { ISupportRequestRepository } from "../domain/repositories/support-request-repository.js";
import type { IRecurringPaymentRepository } from "../domain/repositories/recurring-payment-repository.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import type { IRefreshSessionRepository } from "../domain/repositories/refresh-session-repository.js";
import type { IUserPreferencesRepository } from "../domain/repositories/user-preferences-repository.js";
import type { IBudgetRepository } from "../domain/repositories/budget-repository.js";
import type { IDataRetentionRepository } from "../domain/repositories/data-retention-repository.js";
import type { ICrossBalanceRepository } from "../domain/repositories/cross-balance-repository.js";
import type { IEventRepository } from "../domain/repositories/event-repository.js";
import type { IExpenseCategoryRepository } from "../domain/repositories/expense-category-repository.js";
import type { IExpenseParticipationRepository } from "../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../domain/repositories/expense-repository.js";
import type { IExpenseRequestRepository } from "../domain/repositories/expense-request-repository.js";
import type { IGroupMembershipRepository } from "../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../domain/repositories/group-repository.js";
import type { IReportDataRepository } from "../domain/repositories/report-data-repository.js";
import type { IHouseholdProjectionRepository } from "../domain/repositories/household-projection-repository.js";
import type { IInstallmentPurchaseRepository } from "../domain/repositories/installment-purchase-repository.js";
import type { IInvestmentContributionRepository } from "../domain/repositories/investment-contribution-repository.js";
import type { IInvestmentRepository } from "../domain/repositories/investment-repository.js";
import type { IInvestmentReturnRepository } from "../domain/repositories/investment-return-repository.js";
import type { IShoppingListRepository } from "../domain/repositories/shopping-list-repository.js";
import type { ILoanPaymentRepository } from "../domain/repositories/loan-payment-repository.js";
import type { ILoanRepository } from "../domain/repositories/loan-repository.js";
import type { IMovementRepository } from "../domain/repositories/movement-repository.js";
import type { INotificationRepository } from "../domain/repositories/notification-repository.js";
import type { ISecurityAuditRepository } from "../domain/repositories/security-audit-repository.js";
import type { ISettlementHistoryRepository } from "../domain/repositories/settlement-history-repository.js";
import type { IOwnCategoryRepository } from "../domain/repositories/own-category-repository.js";
import type { ISettlementRepository } from "../domain/repositories/settlement-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import type { PoolStats } from "../application/persistence-metrics.js";
import { createSingleton } from "./connections/singleton.js";
import { createMemoryRepositories } from "./memory/index.js";
import type { PersistenceConfig } from "./persistence-config.js";
import { createDataSource } from "./postgres/data-source.js";
import { createPostgresRepositories } from "./postgres/index.js";
import { createPoolStatsReader } from "./postgres/pool-stats.js";
import { assertSchemaUpToDate } from "./postgres/migrator.js";
import { translatePersistenceError } from "./postgres/postgres-error-translator.js";

export interface Persistence {
    accountRepository: IAccountRepository;
    movementRepository: IMovementRepository;
    installmentPurchaseRepository: IInstallmentPurchaseRepository;
    userRepository: IUserRepository;
    groupRepository: IGroupRepository;
    groupMembershipRepository: IGroupMembershipRepository;
    householdInvitationRepository: IHouseholdInvitationRepository;
    expenseCategoryRepository: IExpenseCategoryRepository;
    ownCategoryRepository: IOwnCategoryRepository;
    expenseRepository: IExpenseRepository;
    expenseParticipationRepository: IExpenseParticipationRepository;
    expenseRequestRepository: IExpenseRequestRepository;
    settlementRepository: ISettlementRepository;
    settlementHistoryRepository: ISettlementHistoryRepository;
    notificationRepository: INotificationRepository;
    budgetRepository: IBudgetRepository;
    crossBalanceRepository: ICrossBalanceRepository;
    loanRepository: ILoanRepository;
    loanPaymentRepository: ILoanPaymentRepository;
    investmentRepository: IInvestmentRepository;
    investmentContributionRepository: IInvestmentContributionRepository;
    investmentReturnRepository: IInvestmentReturnRepository;
    shoppingListRepository: IShoppingListRepository;
    contactRepository: IContactRepository;
    feedbackRepository: IFeedbackRepository;
    releaseNoteRepository: IReleaseNoteRepository;
    supportRequestRepository: ISupportRequestRepository;
    recurringPaymentRepository: IRecurringPaymentRepository;
    refreshSessionRepository: IRefreshSessionRepository;
    accountTokenRepository: IAccountTokenRepository;
    userPreferencesRepository: IUserPreferencesRepository;
    personalDebtRepository: IPersonalDebtRepository;
    debtCollectionRepository: IDebtCollectionRepository;
    householdDebtRepository: IHouseholdDebtRepository;
    householdDebtCollectionRepository: IHouseholdDebtCollectionRepository;
    eventRepository: IEventRepository;
    auditLogRepository: IAuditLogRepository;
    securityAuditRepository: ISecurityAuditRepository;
    householdProjectionRepository: IHouseholdProjectionRepository;
    reportDataRepository: IReportDataRepository;
    dataRetentionRepository: IDataRetentionRepository;
    unitOfWork: UnitOfWork;
    ping(): Promise<void>;
    poolStats(): PoolStats | null;
    close(): Promise<void>;
}

export async function createPersistence(config: PersistenceConfig): Promise<Persistence> {
    if (config.driver === "memory") {
        return {
            ...createMemoryRepositories(),
            ping: () => Promise.resolve(),
            poolStats: () => null,
            close: () => Promise.resolve(),
        };
    }

    const holder = createSingleton({
        name: "postgres",
        create: () => createDataSource(config),
        dispose: (source) => (source.isInitialized ? source.destroy() : Promise.resolve()),
    });
    const dataSource = holder.get();
    try {
        await dataSource.initialize();
    } catch (error) {
        throw translatePersistenceError(error);
    }

    try {
        await assertSchemaUpToDate(dataSource);
    } catch (error) {
        await dataSource.destroy();
        throw translatePersistenceError(error);
    }

    // El pool de pg cuelga del driver de TypeORM; si una version futura lo mueve, poolStats() da null y la prueba de integracion lo detecta.
    const readPool = createPoolStatsReader((dataSource.driver as { master?: unknown }).master, config.poolMax);

    return {
        ...createPostgresRepositories(dataSource),
        poolStats: readPool,
        async ping() {
            if (!dataSource.isInitialized) {
                throw new PersistenceUnavailableError("database unavailable");
            }
            try {
                await dataSource.query("SELECT 1");
            } catch (error) {
                throw translatePersistenceError(error);
            }
        },
        close: () => holder.close(),
    };
}
