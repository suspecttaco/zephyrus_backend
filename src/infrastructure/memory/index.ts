import { notificationRecipients } from "../../domain/notification-recipients.js";
import { ReleaseNoteStatus } from "../../domain/enums.js";
import { ExpenseCategory } from "../../domain/entities/expense-category.js";
import { BASE_CATALOG_CREATED_AT, BASE_EXPENSE_CATEGORIES } from "../../domain/expense-category-catalog.js";
import { InMemoryAccountTokenRepository } from "./in-memory-account-token-repository.js";
import { InMemoryAccountRepository } from "./in-memory-account-repository.js";
import { InMemoryAuditLogRepository } from "./in-memory-audit-log-repository.js";
import { InMemoryBudgetRepository } from "./in-memory-budget-repository.js";
import { InMemoryContactRepository } from "./in-memory-contact-repository.js";
import { InMemoryRecurringPaymentRepository } from "./in-memory-recurring-payment-repository.js";
import { InMemoryRefreshSessionRepository } from "./in-memory-refresh-session-repository.js";
import { InMemoryDebtCollectionRepository } from "./in-memory-debt-collection-repository.js";
import { InMemoryHouseholdDebtCollectionRepository } from "./in-memory-household-debt-collection-repository.js";
import { InMemoryHouseholdDebtRepository } from "./in-memory-household-debt-repository.js";
import { InMemoryPersonalDebtRepository } from "./in-memory-personal-debt-repository.js";
import { InMemoryDataRetentionRepository } from "./in-memory-data-retention-repository.js";
import { InMemoryCrossBalanceRepository } from "./in-memory-cross-balance-repository.js";
import { InMemoryEventRepository } from "./in-memory-event-repository.js";
import { InMemoryExpenseCategoryRepository } from "./in-memory-expense-category-repository.js";
import { InMemoryExpenseParticipationRepository } from "./in-memory-expense-participation-repository.js";
import { InMemoryExpenseRepository } from "./in-memory-expense-repository.js";
import { InMemoryExpenseRequestRepository } from "./in-memory-expense-request-repository.js";
import { InMemoryFeedbackRepository } from "./in-memory-feedback-repository.js";
import { InMemoryReleaseNoteRepository } from "./in-memory-release-note-repository.js";
import { InMemoryGroupMembershipRepository } from "./in-memory-group-membership-repository.js";
import { InMemoryHouseholdInvitationRepository } from "./in-memory-household-invitation-repository.js";
import { InMemoryHouseholdProjectionRepository } from "./in-memory-household-projection-repository.js";
import { InMemoryGroupRepository } from "./in-memory-group-repository.js";
import { InMemoryInstallmentPurchaseRepository } from "./in-memory-installment-purchase-repository.js";
import { InMemoryInvestmentContributionRepository } from "./in-memory-investment-contribution-repository.js";
import { InMemoryInvestmentRepository } from "./in-memory-investment-repository.js";
import { InMemoryInvestmentReturnRepository } from "./in-memory-investment-return-repository.js";
import { InMemorySupportRequestRepository } from "./in-memory-support-request-repository.js";
import { InMemoryShoppingListRepository } from "./in-memory-shopping-list-repository.js";
import { InMemoryLoanPaymentRepository } from "./in-memory-loan-payment-repository.js";
import { InMemoryLoanRepository } from "./in-memory-loan-repository.js";
import { InMemoryOwnCategoryRepository } from "./in-memory-own-category-repository.js";
import { InMemoryNotificationRepository } from "./in-memory-notification-repository.js";
import { InMemoryMovementRepository } from "./in-memory-movement-repository.js";
import { InMemoryReportDataRepository } from "./in-memory-report-data-repository.js";
import { InMemorySettlementHistoryRepository } from "./in-memory-settlement-history-repository.js";
import { InMemorySettlementRepository } from "./in-memory-settlement-repository.js";
import { InMemoryUserPreferencesRepository } from "./in-memory-user-preferences-repository.js";
import { InMemoryUserRepository } from "./in-memory-user-repository.js";
import { MemoryUnitOfWork } from "./memory-unit-of-work.js";

export interface MemoryRepositoriesOptions {
    seedCatalog?: boolean;
}

export function createMemoryRepositories(options: MemoryRepositoriesOptions = {}) {
    const baseCategories =
        options.seedCatalog === false
            ? []
            : BASE_EXPENSE_CATEGORIES.map((category) =>
                  ExpenseCategory.restore({
                      ...category,
                      createdAt: BASE_CATALOG_CREATED_AT,
                      updatedAt: BASE_CATALOG_CREATED_AT,
                  }),
              );

    const accountRepository = new InMemoryAccountRepository();
    const movementRepository = new InMemoryMovementRepository();
    const installmentPurchaseRepository = new InMemoryInstallmentPurchaseRepository();
    const userRepository = new InMemoryUserRepository();
    const groupMembershipRepository = new InMemoryGroupMembershipRepository(userRepository);
    const groupRepository = new InMemoryGroupRepository(groupMembershipRepository);
    const householdInvitationRepository = new InMemoryHouseholdInvitationRepository();
    const expenseCategoryRepository = new InMemoryExpenseCategoryRepository(baseCategories);
    const expenseRepository = new InMemoryExpenseRepository();
    const expenseParticipationRepository = new InMemoryExpenseParticipationRepository(expenseRepository);
    expenseRepository.attachParticipations(expenseParticipationRepository);
    const expenseRequestRepository = new InMemoryExpenseRequestRepository();
    const settlementRepository = new InMemorySettlementRepository();
    const settlementHistoryRepository = new InMemorySettlementHistoryRepository();
    const notificationRepository: InMemoryNotificationRepository = new InMemoryNotificationRepository(
        settlementHistoryRepository,
        async (entry) => {
            const settlement = await settlementRepository.findById(entry.settlementId, { includeDeleted: true });
            if (!settlement) return false;
            const recipients = notificationRecipients({
                debtorId: settlement.fromUserId,
                creditorId: settlement.toUserId,
                actorUserId: entry.actorUserId,
            });
            const users = await userRepository.findByIds(recipients);
            return recipients.length > 0 && users.filter((user) => user.isDeleted()).length === recipients.length;
        },
        async (releaseNoteId): Promise<boolean> => {
            const note = await releaseNoteRepository.findById(releaseNoteId);
            return note?.status !== ReleaseNoteStatus.PUBLISHED;
        },
    );
    const budgetRepository = new InMemoryBudgetRepository();
    const crossBalanceRepository = new InMemoryCrossBalanceRepository();
    const ownCategoryRepository = new InMemoryOwnCategoryRepository([
        async (categoryId) =>
            (await expenseRepository.search({ categoryId, includeDeleted: true, page: 1, limit: 1 })).total > 0,
        (categoryId) => budgetRepository.existsWithCategory(categoryId),
        (categoryId) => movementRepository.existsWithCategory(categoryId),
        (categoryId) => recurringPaymentRepository.existsWithCategory(categoryId),
        (categoryId) => installmentPurchaseRepository.existsWithCategory(categoryId),
    ]);
    const loanRepository = new InMemoryLoanRepository();
    const loanPaymentRepository = new InMemoryLoanPaymentRepository();
    const investmentRepository = new InMemoryInvestmentRepository();
    const investmentContributionRepository = new InMemoryInvestmentContributionRepository();
    const investmentReturnRepository = new InMemoryInvestmentReturnRepository();
    const shoppingListRepository = new InMemoryShoppingListRepository();
    const contactRepository = new InMemoryContactRepository();
    const recurringPaymentRepository = new InMemoryRecurringPaymentRepository(movementRepository);
    const refreshSessionRepository = new InMemoryRefreshSessionRepository();
    const accountTokenRepository = new InMemoryAccountTokenRepository();
    const userPreferencesRepository = new InMemoryUserPreferencesRepository(userRepository);
    const personalDebtRepository = new InMemoryPersonalDebtRepository();
    const debtCollectionRepository = new InMemoryDebtCollectionRepository();
    const householdDebtRepository = new InMemoryHouseholdDebtRepository();
    const householdDebtCollectionRepository = new InMemoryHouseholdDebtCollectionRepository();
    const feedbackRepository = new InMemoryFeedbackRepository();
    const supportRequestRepository = new InMemorySupportRequestRepository();
    const releaseNoteRepository: InMemoryReleaseNoteRepository = new InMemoryReleaseNoteRepository(
        (userId, releaseNoteId): boolean => notificationRepository.hasReleaseNote(userId, releaseNoteId),
    );
    const eventRepository = new InMemoryEventRepository();
    const auditLogRepository = new InMemoryAuditLogRepository();
    const householdProjectionRepository = new InMemoryHouseholdProjectionRepository();

    const reportDataRepository = new InMemoryReportDataRepository(
        expenseRepository,
        expenseParticipationRepository,
        movementRepository,
        personalDebtRepository,
        debtCollectionRepository,
    );

    const dataRetentionRepository = new InMemoryDataRetentionRepository({
        sessions: refreshSessionRepository.retention,
        accountTokens: accountTokenRepository.retention,
        expenseRequests: expenseRequestRepository.retention,
        householdInvitations: householdInvitationRepository.retention,
    });

    const unitOfWork = new MemoryUnitOfWork([
        accountRepository,
        movementRepository,
        installmentPurchaseRepository,
        userRepository,
        groupRepository,
        groupMembershipRepository,
        householdInvitationRepository,
        expenseCategoryRepository,
        ownCategoryRepository,
        expenseRepository,
        expenseParticipationRepository,
        expenseRequestRepository,
        settlementRepository,
        settlementHistoryRepository,
        notificationRepository,
        budgetRepository,
        crossBalanceRepository,
        loanRepository,
        loanPaymentRepository,
        investmentRepository,
        investmentContributionRepository,
        investmentReturnRepository,
        shoppingListRepository,
        contactRepository,
        feedbackRepository,
        releaseNoteRepository,
        supportRequestRepository,
        recurringPaymentRepository,
        refreshSessionRepository,
        accountTokenRepository,
        userPreferencesRepository,
        personalDebtRepository,
        debtCollectionRepository,
        householdDebtRepository,
        householdDebtCollectionRepository,
        eventRepository,
        auditLogRepository,
        householdProjectionRepository,
    ]);

    return {
        accountRepository,
        movementRepository,
        installmentPurchaseRepository,
        userRepository,
        groupRepository,
        groupMembershipRepository,
        householdInvitationRepository,
        expenseCategoryRepository,
        ownCategoryRepository,
        expenseRepository,
        expenseParticipationRepository,
        expenseRequestRepository,
        settlementRepository,
        settlementHistoryRepository,
        notificationRepository,
        budgetRepository,
        crossBalanceRepository,
        loanRepository,
        loanPaymentRepository,
        investmentRepository,
        investmentContributionRepository,
        investmentReturnRepository,
        shoppingListRepository,
        contactRepository,
        feedbackRepository,
        releaseNoteRepository,
        supportRequestRepository,
        recurringPaymentRepository,
        refreshSessionRepository,
        accountTokenRepository,
        userPreferencesRepository,
        personalDebtRepository,
        debtCollectionRepository,
        householdDebtRepository,
        householdDebtCollectionRepository,
        eventRepository,
        auditLogRepository,
        securityAuditRepository: auditLogRepository,
        householdProjectionRepository,
        reportDataRepository,
        dataRetentionRepository,
        unitOfWork,
    };
}
