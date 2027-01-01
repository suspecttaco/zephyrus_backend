import type { DataSource } from "typeorm";
import { PostgresAccountRepository } from "./postgres-account-repository.js";
import { PostgresAuditLogRepository } from "./postgres-audit-log-repository.js";
import { PostgresSecurityAuditRepository } from "./postgres-security-audit-repository.js";
import { PostgresBudgetRepository } from "./postgres-budget-repository.js";
import { PostgresContactRepository } from "./postgres-contact-repository.js";
import { PostgresRecurringPaymentRepository } from "./postgres-recurring-payment-repository.js";
import { PostgresAccountTokenRepository } from "./postgres-account-token-repository.js";
import { PostgresRefreshSessionRepository } from "./postgres-refresh-session-repository.js";
import { PostgresDebtCollectionRepository } from "./postgres-debt-collection-repository.js";
import { PostgresHouseholdDebtCollectionRepository } from "./postgres-household-debt-collection-repository.js";
import { PostgresHouseholdDebtRepository } from "./postgres-household-debt-repository.js";
import { PostgresPersonalDebtRepository } from "./postgres-personal-debt-repository.js";
import { PostgresDataRetentionRepository } from "./postgres-data-retention-repository.js";
import { PostgresCrossBalanceRepository } from "./postgres-cross-balance-repository.js";
import { PostgresEventRepository } from "./postgres-event-repository.js";
import { PostgresExpenseCategoryRepository } from "./postgres-expense-category-repository.js";
import { PostgresExpenseParticipationRepository } from "./postgres-expense-participation-repository.js";
import { PostgresExpenseRepository } from "./postgres-expense-repository.js";
import { PostgresExpenseRequestRepository } from "./postgres-expense-request-repository.js";
import { PostgresFeedbackRepository } from "./postgres-feedback-repository.js";
import { PostgresReleaseNoteRepository } from "./postgres-release-note-repository.js";
import { PostgresSupportRequestRepository } from "./postgres-support-request-repository.js";
import { PostgresHouseholdInvitationRepository } from "./postgres-household-invitation-repository.js";
import { PostgresGroupMembershipRepository } from "./postgres-group-membership-repository.js";
import { PostgresGroupRepository } from "./postgres-group-repository.js";
import { PostgresHouseholdProjectionRepository } from "./postgres-household-projection-repository.js";
import { PostgresInstallmentPurchaseRepository } from "./postgres-installment-purchase-repository.js";
import { PostgresInvestmentContributionRepository } from "./postgres-investment-contribution-repository.js";
import { PostgresInvestmentRepository } from "./postgres-investment-repository.js";
import { PostgresInvestmentReturnRepository } from "./postgres-investment-return-repository.js";
import { PostgresShoppingListRepository } from "./postgres-shopping-list-repository.js";
import { PostgresLoanPaymentRepository } from "./postgres-loan-payment-repository.js";
import { PostgresLoanRepository } from "./postgres-loan-repository.js";
import { PostgresMovementRepository } from "./postgres-movement-repository.js";
import { PostgresOwnCategoryRepository } from "./postgres-own-category-repository.js";
import { PostgresNotificationRepository } from "./postgres-notification-repository.js";
import { PostgresReportDataRepository } from "./postgres-report-data-repository.js";
import { PostgresSettlementHistoryRepository } from "./postgres-settlement-history-repository.js";
import { PostgresSettlementRepository } from "./postgres-settlement-repository.js";
import { PostgresUnitOfWork } from "./postgres-unit-of-work.js";
import type { PostgresUnitOfWorkOptions } from "./postgres-unit-of-work.js";
import { PostgresUserPreferencesRepository } from "./postgres-user-preferences-repository.js";
import { PostgresUserRepository } from "./postgres-user-repository.js";
import { TransactionContext } from "./transaction-context.js";

export function createPostgresRepositories(
    dataSource: DataSource,
    options: { unitOfWork?: PostgresUnitOfWorkOptions } = {},
) {
    const context = new TransactionContext(dataSource);

    return {
        accountRepository: new PostgresAccountRepository(context),
        movementRepository: new PostgresMovementRepository(context),
        installmentPurchaseRepository: new PostgresInstallmentPurchaseRepository(context),
        userRepository: new PostgresUserRepository(context),
        groupRepository: new PostgresGroupRepository(context),
        groupMembershipRepository: new PostgresGroupMembershipRepository(context),
        householdInvitationRepository: new PostgresHouseholdInvitationRepository(context),
        expenseCategoryRepository: new PostgresExpenseCategoryRepository(context),
        ownCategoryRepository: new PostgresOwnCategoryRepository(context),
        expenseRepository: new PostgresExpenseRepository(context),
        expenseParticipationRepository: new PostgresExpenseParticipationRepository(context),
        expenseRequestRepository: new PostgresExpenseRequestRepository(context),
        dataRetentionRepository: new PostgresDataRetentionRepository(context),
        settlementRepository: new PostgresSettlementRepository(context),
        settlementHistoryRepository: new PostgresSettlementHistoryRepository(context),
        notificationRepository: new PostgresNotificationRepository(context),
        budgetRepository: new PostgresBudgetRepository(context),
        crossBalanceRepository: new PostgresCrossBalanceRepository(context),
        loanRepository: new PostgresLoanRepository(context),
        loanPaymentRepository: new PostgresLoanPaymentRepository(context),
        investmentRepository: new PostgresInvestmentRepository(context),
        investmentContributionRepository: new PostgresInvestmentContributionRepository(context),
        investmentReturnRepository: new PostgresInvestmentReturnRepository(context),
        shoppingListRepository: new PostgresShoppingListRepository(context),
        contactRepository: new PostgresContactRepository(context),
        feedbackRepository: new PostgresFeedbackRepository(context),
        releaseNoteRepository: new PostgresReleaseNoteRepository(context),
        supportRequestRepository: new PostgresSupportRequestRepository(context),
        recurringPaymentRepository: new PostgresRecurringPaymentRepository(context),
        refreshSessionRepository: new PostgresRefreshSessionRepository(context),
        accountTokenRepository: new PostgresAccountTokenRepository(context),
        userPreferencesRepository: new PostgresUserPreferencesRepository(context),
        personalDebtRepository: new PostgresPersonalDebtRepository(context),
        debtCollectionRepository: new PostgresDebtCollectionRepository(context),
        householdDebtRepository: new PostgresHouseholdDebtRepository(context),
        householdDebtCollectionRepository: new PostgresHouseholdDebtCollectionRepository(context),
        eventRepository: new PostgresEventRepository(context),
        auditLogRepository: new PostgresAuditLogRepository(context),
        securityAuditRepository: new PostgresSecurityAuditRepository(dataSource),
        householdProjectionRepository: new PostgresHouseholdProjectionRepository(context),
        reportDataRepository: new PostgresReportDataRepository(context),
        unitOfWork: new PostgresUnitOfWork(dataSource, context, options.unitOfWork),
    };
}
