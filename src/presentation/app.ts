import express from "express";
import type { Express } from "express";
import compression from "compression";
import cors from "cors";
import { directUnitOfWork } from "../application/unit-of-work.js";
import type { UnitOfWork } from "../application/unit-of-work.js";
import type { PasswordHasher } from "../application/password-hasher.js";
import type { TokenService } from "../application/token-service.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import { ChangeUserRole } from "../application/use-cases/change-user-role.js";
import { GetCurrentUser } from "../application/use-cases/get-current-user.js";
import { GetUser } from "../application/use-cases/get-user.js";
import { ListUsers } from "../application/use-cases/list-users.js";
import { LoginUser } from "../application/use-cases/login-user.js";
import { RegisterUser } from "../application/use-cases/register-user.js";
import type { IAccountRepository } from "../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../domain/repositories/movement-repository.js";
import { CancelInstallmentPurchase } from "../application/use-cases/cancel-installment-purchase.js";
import { AdvanceInstallments } from "../application/use-cases/advance-installments.js";
import { AdvanceInstallmentsForOwner } from "../application/use-cases/installment-purchases/advance-installments-for-owner.js";
import { ChangeInstallmentPostingDate } from "../application/use-cases/installment-purchases/change-installment-posting-date.js";
import { EditInstallmentPurchase } from "../application/use-cases/installment-purchases/edit-installment-purchase.js";
import { PreviewInstallmentPurchase } from "../application/use-cases/installment-purchases/preview-installment-purchase.js";
import { CreateInstallmentPurchaseForOwner } from "../application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { GetInstallmentPurchasesSummary } from "../application/use-cases/installment-purchases/get-installment-purchases-summary.js";
import { GetInstallmentPurchase } from "../application/use-cases/installment-purchases/get-installment-purchase.js";
import { ListInstallmentPurchases } from "../application/use-cases/installment-purchases/list-installment-purchases.js";
import { CreateAccount } from "../application/use-cases/create-account.js";
import { DeleteAccount } from "../application/use-cases/delete-account.js";
import { DeleteMovement } from "../application/use-cases/delete-movement.js";
import { GetAccount } from "../application/use-cases/get-account.js";
import { ListCardPayments } from "../application/use-cases/list-card-payments.js";
import { RegisterCardPayment } from "../application/use-cases/register-card-payment.js";
import { GetAccountSummary } from "../application/use-cases/get-account-summary.js";
import { GetStatementCycleView } from "../application/use-cases/get-statement-cycle-view.js";
import { ListAllMovements } from "../application/use-cases/list-all-movements.js";
import { ListCardCutoffs } from "../application/use-cases/list-card-cutoffs.js";
import { GetMovement, ListAccountMovements } from "../application/use-cases/list-account-movements.js";
import { ListAccounts } from "../application/use-cases/list-accounts.js";
import { RegisterMovement } from "../application/use-cases/register-movement.js";
import { UpdateAccount } from "../application/use-cases/update-account.js";
import { UpdateMovement } from "../application/use-cases/update-movement.js";
import { DEFAULT_LOGIN_RATE_LIMIT_CONFIG, LoginThrottle } from "../application/login-throttle.js";
import { AttemptGuardedLogin } from "../application/use-cases/attempt-guarded-login.js";
import { MemoryLoginAttemptStore } from "../application/memory-login-attempt-store.js";
import { MemoryTokenRevocationStore } from "../application/memory-token-revocation-store.js";
import type { TokenRevocationStore } from "../application/token-revocation-store.js";
import { Logout } from "../application/use-cases/logout.js";
import { AuditedRefresh } from "../application/audited-refresh.js";
import { RefreshThrottle } from "../application/refresh-throttle.js";
import { DEFAULT_REFRESH_RATE_LIMIT_CONFIG, DEFAULT_SESSION_CONFIG } from "../application/session-config.js";
import type { SessionConfig } from "../application/session-config.js";
import { SessionIssuer } from "../application/session-issuer.js";
import { SessionRevoker } from "../application/session-revoker.js";
import { RefreshAuthSession } from "../application/use-cases/auth/refresh-session.js";
import { RevokeSession } from "../application/use-cases/auth/revoke-session.js";
import type { IRefreshSessionRepository } from "../domain/repositories/refresh-session-repository.js";
import { createAuthenticate } from "./authenticate.js";
import { createErrorHandler, notFoundHandler } from "./error-handlers.js";
import { REQUEST_ID_HEADER, rebindRequestScope, requestContext } from "./request-logging.js";
import { addAccountRoutes } from "./routes/account-routes.js";
import { addAuthRoutes } from "./routes/auth-routes.js";
import { addAccountGoogleRoutes, addGoogleAuthRoutes } from "./routes/google-auth-routes.js";
import type { GoogleIdentityProvider } from "../application/google-identity-provider.js";
import { DEFAULT_GOOGLE_RETURN_LIMIT, GoogleReturnThrottle } from "../application/google-return-throttle.js";
import type { LoginAttemptStore } from "../application/login-attempt-store.js";
import { GetAuthMethods } from "../application/use-cases/google/get-auth-methods.js";
import { SignInWithGoogle } from "../application/use-cases/google/sign-in-with-google.js";
import { StartGoogleFlow } from "../application/use-cases/google/start-google-flow.js";
import { GoogleReturnReader } from "../application/google-return.js";
import { CompleteGoogleReturn } from "../application/use-cases/google/complete-google-return.js";
import { LinkGoogle } from "../application/use-cases/google/link-google.js";
import { RequestGoogleLink } from "../application/use-cases/google/request-google-link.js";
import { UnlinkGoogle } from "../application/use-cases/google/unlink-google.js";
import { addRealtimeRoutes } from "./routes/realtime-routes.js";
import { addInstallmentPurchaseRoutes } from "./routes/installment-purchase-routes.js";
import { addMovementRoutes } from "./routes/movement-routes.js";
import { addAllMovementsRoutes } from "./routes/all-movements-routes.js";
import type { HealthProbes } from "../application/service-health.js";
import { addHealthRoutes } from "./routes/health-routes.js";
import { addMetricsRoutes } from "./routes/metrics-routes.js";
import type { MetricsAccess } from "../application/performance-metrics.js";
import type { RequestCacheOutcomes } from "../application/cache-outcome.js";
import { cacheDiagnostics } from "./cache-diagnostics.js";
import { DEFAULT_BODY_LIMIT_BYTES, applyHttpHardening, jsonBodyParser } from "./http-hardening.js";
import { addDocsRoutes } from "./routes/docs-routes.js";
import { buildOpenApiDocument } from "./openapi/openapi.js";
import { addProfileRoutes } from "./routes/profile-routes.js";
import { addSessionRoutes } from "./routes/session-routes.js";
import { addUserRoutes } from "./routes/user-routes.js";
import { PreferencesTimeZoneResolver } from "../application/time-zone-resolver.js";
import { addUserPreferencesRoutes } from "./routes/user-preferences-routes.js";
import { GetUserPreferences } from "../application/use-cases/preferences/get-user-preferences.js";
import { ListCurrencies } from "../application/use-cases/preferences/list-currencies.js";
import { ListTimeZones } from "../application/use-cases/preferences/list-time-zones.js";
import { ListLocales } from "../application/use-cases/preferences/list-locales.js";
import { UpdateUserPreferences } from "../application/use-cases/preferences/update-user-preferences.js";
import type { IUserPreferencesRepository } from "../domain/repositories/user-preferences-repository.js";
import { createProtectedRouter, createPublicRouter } from "./route-access.js";
import { addBudgetRoutes } from "./routes/budget-routes.js";
import { addCategoryRoutes } from "./routes/category-routes.js";
import { addHouseholdCategoryRoutes, addPersonalCategoryRoutes } from "./routes/scoped-category-routes.js";
import { addPublicCatalogRoutes } from "./routes/catalog-routes.js";
import { addExpenseRoutes } from "./routes/expense-routes.js";
import { addGroupBalanceRoutes } from "./routes/group-balance-routes.js";
import { addDashboardRoutes } from "./routes/dashboard-routes.js";
import { addMyShareRoutes } from "./routes/my-share-routes.js";
import { addGroupRoutes } from "./routes/group-routes.js";
import { addParticipationRoutes } from "./routes/participation-routes.js";
import { addAuditLogRoutes } from "./routes/audit-log-routes.js";
import { ListAuditLogs } from "../application/use-cases/audit/list-audit-logs.js";
import { AuditLogSink } from "../application/audit-log-sink.js";
import type { IAuditLogRepository } from "../domain/repositories/audit-log-repository.js";
import type { ISecurityAuditRepository } from "../domain/repositories/security-audit-repository.js";
import { noopAccountEmailDispatcher } from "../application/account-email.js";
import type { AccountEmailDispatcher } from "../application/account-email.js";
import { InvitationThrottle } from "../application/invitation-throttle.js";
import { AcceptInvitation } from "../application/use-cases/invitations/accept-invitation.js";
import { CreateInvitation } from "../application/use-cases/invitations/create-invitation.js";
import { ListInvitations } from "../application/use-cases/invitations/list-invitations.js";
import { PreviewInvitation } from "../application/use-cases/invitations/preview-invitation.js";
import { RevokeInvitation } from "../application/use-cases/invitations/revoke-invitation.js";
import type { IHouseholdInvitationRepository } from "../domain/repositories/household-invitation-repository.js";
import { addInvitationRoutes } from "./routes/invitation-routes.js";
import { AccountEmailThrottle } from "../application/account-email-throttle.js";
import { CurrentPasswordGuard } from "../application/current-password-guard.js";
import { ChangeCodeGuard } from "../application/change-code-guard.js";
import { RequestChangeCode } from "../application/use-cases/account-recovery/request-change-code.js";
import { VerificationSender } from "../application/verification-sender.js";
import { ChangePassword } from "../application/use-cases/account-recovery/change-password.js";
import { ConfirmEmail } from "../application/use-cases/account-recovery/confirm-email.js";
import { RequestEmailVerification } from "../application/use-cases/account-recovery/request-email-verification.js";
import { RequestPasswordRecovery } from "../application/use-cases/account-recovery/request-password-recovery.js";
import { ResetPassword } from "../application/use-cases/account-recovery/reset-password.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import { addAccountRecoveryRoutes, addAccountSecurityRoutes } from "./routes/account-recovery-routes.js";
import { AuditedLogin } from "../application/audited-login.js";
import { AuditedRegisterUser } from "../application/audited-register-user.js";
import { BestEffortSecurityAuditRecorder } from "../application/security-audit-recorder.js";
import type { SecurityAuditRecorder } from "../application/security-audit-recorder.js";
import { SubjectFingerprint } from "../application/security-subject-fingerprint.js";
import { addReportRoutes } from "./routes/report-routes.js";
import type { ComputePool } from "../application/compute-pool.js";
import type { ReportCache } from "../application/report-cache.js";
import { ExportExecutiveReport } from "../application/use-cases/reports/export-executive-report.js";
import { GetAnalyticsReport } from "../application/use-cases/reports/get-analytics-report.js";
import { GetBalanceReport } from "../application/use-cases/reports/get-balance-report.js";
import { GetBudgetReport } from "../application/use-cases/reports/get-budget-report.js";
import { GetDistributionReport } from "../application/use-cases/reports/get-distribution-report.js";
import { GetMonthlyReport } from "../application/use-cases/reports/get-monthly-report.js";
import type { IReportDataRepository } from "../domain/repositories/report-data-repository.js";
import { addHouseholdSummaryRoutes } from "./routes/household-summary-routes.js";
import { GetHouseholdSummary } from "../application/use-cases/projections/get-household-summary.js";
import { HouseholdProjectionRunner } from "../application/projections/household-projection-runner.js";
import type { IHouseholdProjectionRepository } from "../domain/repositories/household-projection-repository.js";
import { addEventRoutes } from "./routes/event-routes.js";
import { ListDomainEvents } from "../application/use-cases/events/list-domain-events.js";
import { addNotificationRoutes } from "./routes/notification-routes.js";
import { addInvestmentRoutes } from "./routes/investment-routes.js";
import { addShoppingListRoutes } from "./routes/shopping-list-routes.js";
import { addPersonalDebtRoutes } from "./routes/personal-debt-routes.js";
import { PersonalDebtContactUsage } from "../application/personal-debt-contact-usage.js";
import { CancelPersonalDebt } from "../application/use-cases/personal-debts/cancel-personal-debt.js";
import { SetPersonalDebtDueDate } from "../application/use-cases/personal-debts/set-personal-debt-due-date.js";
import { CollectContactDebts } from "../application/use-cases/personal-debts/collect-contact-debts.js";
import { GetContactReceivable } from "../application/use-cases/personal-debts/contact-receivable.js";
import { CreatePersonalDebt } from "../application/use-cases/personal-debts/create-personal-debt.js";
import { MovementMarker } from "../application/use-cases/personal-debts/movement-marks.js";
import { PersonalDebtViewBuilder } from "../application/use-cases/personal-debts/personal-debt-views.js";
import { RecordCollectionIncome } from "../application/use-cases/personal-debts/record-collection-income.js";
import { RegisterDebtCollection } from "../application/use-cases/personal-debts/register-debt-collection.js";
import {
    GetDebtSummary,
    GetPersonalDebt,
    ListDebtCollections,
    ListPersonalDebts,
} from "../application/use-cases/personal-debts/queries.js";
import { SyncDebtsForPurchase } from "../application/use-cases/personal-debts/sync-debts-for-purchase.js";
import type { IDebtCollectionRepository } from "../domain/repositories/debt-collection-repository.js";
import type { IPersonalDebtRepository } from "../domain/repositories/personal-debt-repository.js";
import { addContactRoutes } from "./routes/contact-routes.js";
import { addFeedbackRoutes } from "./routes/feedback-routes.js";
import { addSupportRoutes } from "./routes/support-routes.js";
import { addEmailChangeRoutes, addOwnEmailChangeRoutes } from "./routes/account-recovery-routes.js";
import { AccountSupportProcessor } from "../application/account-support-processor.js";
import type { SupportMail } from "../application/support-email.js";
import { CancelEmailChange } from "../application/use-cases/support/cancel-email-change.js";
import { ConfirmEmailChange } from "../application/use-cases/support/confirm-email-change.js";
import { GetOwnEmailChange } from "../application/use-cases/support/get-own-email-change.js";
import { GetSupportAccount } from "../application/use-cases/support/get-support-account.js";
import { ListSupportRequests } from "../application/use-cases/support/list-support-requests.js";
import { RequestEmailChange } from "../application/use-cases/support/request-email-change.js";
import { SendSupportPasswordLink } from "../application/use-cases/support/send-support-password-link.js";
import type { ISupportRequestRepository } from "../domain/repositories/support-request-repository.js";
import { FeedbackThrottle } from "../application/feedback-throttle.js";
import { DEFAULT_RESOURCE_LIMITS } from "../application/resource-limits.js";
import type { ResourceLimits } from "../application/resource-limits.js";
import type { RegisterThrottle } from "../application/register-throttle.js";
import type { WriteQuota } from "../application/write-quota.js";
import { GetHouseholdLimits } from "../application/use-cases/limits/get-household-limits.js";
import { GetUserLimits } from "../application/use-cases/limits/get-user-limits.js";
import { addLimitsRoutes } from "./routes/limits-routes.js";
import { createWriteQuotaGuard } from "./write-quota.js";
import { SendFeedback } from "../application/use-cases/feedback/send-feedback.js";
import { ListFeedback } from "../application/use-cases/feedback/list-feedback.js";
import { UpdateFeedbackStatus } from "../application/use-cases/feedback/update-feedback-status.js";
import type { IFeedbackRepository } from "../domain/repositories/feedback-repository.js";
import { noStore } from "./http.js";
import { addReleaseNoteRoutes, RELEASE_NOTES_PATH } from "./routes/release-note-routes.js";
import { CreateReleaseNote } from "../application/use-cases/release-notes/create-release-note.js";
import { DeleteReleaseNote } from "../application/use-cases/release-notes/delete-release-note.js";
import { ListManagedReleaseNotes } from "../application/use-cases/release-notes/list-managed-release-notes.js";
import { ListPendingReleaseNotes } from "../application/use-cases/release-notes/list-pending-release-notes.js";
import { ListReleaseNotes } from "../application/use-cases/release-notes/list-release-notes.js";
import { MarkReleaseNotesSeen } from "../application/use-cases/release-notes/mark-release-notes-seen.js";
import { MaterializeReleaseNotifications } from "../application/use-cases/release-notes/materialize-release-notifications.js";
import { UpdateReleaseNote } from "../application/use-cases/release-notes/update-release-note.js";
import type { IReleaseNoteRepository } from "../domain/repositories/release-note-repository.js";
import { addRecurringPaymentRoutes } from "./routes/recurring-payment-routes.js";
import { ConfirmRecurringPayment } from "../application/use-cases/recurring-payments/confirm-recurring-payment.js";
import { CreateRecurringPayment } from "../application/use-cases/recurring-payments/create-recurring-payment.js";
import { DeleteRecurringPayment } from "../application/use-cases/recurring-payments/delete-recurring-payment.js";
import { GetRecurringPayment } from "../application/use-cases/recurring-payments/get-recurring-payment.js";
import { ListRecurringPaymentOccurrences } from "../application/use-cases/recurring-payments/list-recurring-payment-occurrences.js";
import { ListRecurringPayments } from "../application/use-cases/recurring-payments/list-recurring-payments.js";
import { UpdateRecurringPayment } from "../application/use-cases/recurring-payments/update-recurring-payment.js";
import type { ContactUsage } from "../application/contact-usage.js";
import { ArchiveContact } from "../application/use-cases/contacts/archive-contact.js";
import { CreateContact } from "../application/use-cases/contacts/create-contact.js";
import { DeleteContact } from "../application/use-cases/contacts/delete-contact.js";
import { GetContact } from "../application/use-cases/contacts/get-contact.js";
import { ListContacts } from "../application/use-cases/contacts/list-contacts.js";
import { RestoreContact } from "../application/use-cases/contacts/restore-contact.js";
import { UpdateContact } from "../application/use-cases/contacts/update-contact.js";
import type { IContactRepository } from "../domain/repositories/contact-repository.js";
import type { IRecurringPaymentRepository } from "../domain/repositories/recurring-payment-repository.js";
import { addLoanRoutes } from "./routes/loan-routes.js";
import { addHouseholdDebtRoutes } from "./routes/household-debt-routes.js";
import { addSettlementRoutes } from "./routes/settlement-routes.js";
import type { IBudgetRepository } from "../domain/repositories/budget-repository.js";
import type { ICrossBalanceRepository } from "../domain/repositories/cross-balance-repository.js";
import type { IExpenseCategoryRepository } from "../domain/repositories/expense-category-repository.js";
import type { IOwnCategoryRepository } from "../domain/repositories/own-category-repository.js";
import type { IExpenseParticipationRepository } from "../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../domain/repositories/expense-repository.js";
import type { IExpenseRequestRepository } from "../domain/repositories/expense-request-repository.js";
import type { IGroupMembershipRepository } from "../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../domain/repositories/group-repository.js";
import type { IInvestmentContributionRepository } from "../domain/repositories/investment-contribution-repository.js";
import type { IInvestmentRepository } from "../domain/repositories/investment-repository.js";
import type { IInvestmentReturnRepository } from "../domain/repositories/investment-return-repository.js";
import type { IShoppingListRepository } from "../domain/repositories/shopping-list-repository.js";
import type { IHouseholdDebtCollectionRepository } from "../domain/repositories/household-debt-collection-repository.js";
import type { IHouseholdDebtRepository } from "../domain/repositories/household-debt-repository.js";
import type { ILoanPaymentRepository } from "../domain/repositories/loan-payment-repository.js";
import type { ILoanRepository } from "../domain/repositories/loan-repository.js";
import type { INotificationRepository } from "../domain/repositories/notification-repository.js";
import type { ISettlementHistoryRepository } from "../domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../domain/repositories/settlement-repository.js";
import { DomainEventBus } from "../application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../application/domain-event-recorder.js";
import type { TransactionalEventSink } from "../application/domain-event-recorder.js";
import type { IEventRepository } from "../domain/repositories/event-repository.js";
import { CrossBalanceLedger } from "../application/cross-balance-ledger.js";
import { CreateExpense } from "../application/use-cases/create-expense.js";
import { CreateBudget } from "../application/use-cases/budgets/create-budget.js";
import { ListBudgets } from "../application/use-cases/budgets/list-budgets.js";
import { ArchiveScopedCategory } from "../application/use-cases/categories/archive-scoped-category.js";
import {
    HouseholdCategoryAccess,
    PersonalCategoryAccess,
    type CategoryAccess,
} from "../application/use-cases/categories/category-access.js";
import { CreateScopedCategory } from "../application/use-cases/categories/create-scoped-category.js";
import { ListScopedCategories } from "../application/use-cases/categories/list-scoped-categories.js";
import { RenameScopedCategory } from "../application/use-cases/categories/rename-scoped-category.js";
import { RestoreScopedCategory } from "../application/use-cases/categories/restore-scoped-category.js";
import { CategoryResolver } from "../application/category-resolver.js";
import { GetCategory } from "../application/use-cases/categories/get-category.js";
import { ListCategories } from "../application/use-cases/categories/list-categories.js";
import { ListPublicCatalog } from "../application/use-cases/categories/list-public-catalog.js";
import { SplitExpense } from "../application/use-cases/expenses/split-expense.js";
import { CreateExpenseForGroup } from "../application/use-cases/expenses/create-expense-for-group.js";
import { DeleteExpense } from "../application/use-cases/expenses/delete-expense.js";
import { GetExpense } from "../application/use-cases/expenses/get-expense.js";
import { ListExpenses } from "../application/use-cases/expenses/list-expenses.js";
import { UpdateExpense } from "../application/use-cases/expenses/update-expense.js";
import { CreateGroupForUser } from "../application/use-cases/groups/create-group-for-user.js";
import { DeleteGroup } from "../application/use-cases/groups/delete-group.js";
import { GetGroup } from "../application/use-cases/groups/get-group.js";
import type { TrustProxySetting } from "../application/trust-proxy-setting.js";
import { GetGroupLedger } from "../application/use-cases/get-group-ledger.js";
import { GetGroupLedgerPage } from "../application/use-cases/groups/get-group-ledger-view.js";
import { GetDashboardSummary } from "../application/use-cases/dashboard/get-dashboard-summary.js";
import { GetMyShare } from "../application/use-cases/my-share/get-my-share.js";
import { GetMyShareDetail } from "../application/use-cases/my-share/get-my-share-detail.js";
import { passThroughGroupViewCache } from "../application/group-view-cache.js";
import type { GroupViewCache } from "../application/group-view-cache.js";
import { GetGroupDebts } from "../application/use-cases/groups/get-group-debts.js";
import { GetGroupNetBalances } from "../application/use-cases/groups/get-group-net-balances.js";
import { GetGroupBalance } from "../application/use-cases/groups/get-group-balance.js";
import { ListGroups } from "../application/use-cases/groups/list-groups.js";
import { UpdateGroupDetails } from "../application/use-cases/groups/update-group-details.js";
import { ListMembers } from "../application/use-cases/members/list-members.js";
import { RemoveMember } from "../application/use-cases/members/remove-member.js";
import { UpdateMemberRole } from "../application/use-cases/members/update-member-role.js";
import { CreateParticipation } from "../application/use-cases/participations/create-participation.js";
import { DeleteParticipation } from "../application/use-cases/participations/delete-participation.js";
import { GetParticipation } from "../application/use-cases/participations/get-participation.js";
import { ListParticipations } from "../application/use-cases/participations/list-participations.js";
import { UpdateParticipation } from "../application/use-cases/participations/update-participation.js";
import { CountUnreadNotifications } from "../application/use-cases/notifications/count-unread-notifications.js";
import { GetNotification } from "../application/use-cases/notifications/get-notification.js";
import { ListNotifications } from "../application/use-cases/notifications/list-notifications.js";
import { MarkAllNotificationsRead } from "../application/use-cases/notifications/mark-all-notifications-read.js";
import { MarkNotificationRead } from "../application/use-cases/notifications/mark-notification-read.js";
import type { SettlementEventPublisher } from "../application/settlement-events.js";
import { CreateInvestmentForGroup } from "../application/use-cases/investments/create-investment-for-group.js";
import { GetInvestment } from "../application/use-cases/investments/get-investment.js";
import { ListInvestmentContributions } from "../application/use-cases/investments/list-investment-contributions.js";
import { ListInvestmentReturns } from "../application/use-cases/investments/list-investment-returns.js";
import { ListInvestments } from "../application/use-cases/investments/list-investments.js";
import { RegisterContributionForGroup } from "../application/use-cases/investments/register-contribution-for-group.js";
import { RegisterInvestmentReturn } from "../application/use-cases/investments/register-investment-return.js";
import { AddShoppingListItem } from "../application/use-cases/shopping-lists/add-shopping-list-item.js";
import { CreateShoppingListForGroup } from "../application/use-cases/shopping-lists/create-shopping-list-for-group.js";
import { GetShoppingList } from "../application/use-cases/shopping-lists/get-shopping-list.js";
import { ListShoppingListItems } from "../application/use-cases/shopping-lists/list-shopping-list-items.js";
import { ListShoppingLists } from "../application/use-cases/shopping-lists/list-shopping-lists.js";
import { PurchaseShoppingListItem } from "../application/use-cases/shopping-lists/purchase-shopping-list-item.js";
import { CreateHouseholdDebt } from "../application/use-cases/household-debts/create-household-debt.js";
import { ExpenseDebtViews } from "../application/use-cases/household-debts/expense-debt-views.js";
import { HouseholdDebtNotifier } from "../application/use-cases/household-debts/household-debt-notifier.js";
import {
    GetHouseholdDebt,
    GetHouseholdDebtSummary,
    ListHouseholdDebtCollections,
    ListHouseholdDebts,
} from "../application/use-cases/household-debts/household-debt-queries.js";
import {
    CancelHouseholdDebt,
    DisputeHouseholdDebt,
    ResolveHouseholdDebtDispute,
    SetHouseholdDebtDueDate,
    WithdrawHouseholdDebtDispute,
} from "../application/use-cases/household-debts/household-debt-transitions.js";
import { RegisterHouseholdDebtCollection } from "../application/use-cases/household-debts/register-household-debt-collection.js";
import { GetLoan } from "../application/use-cases/loans/get-loan.js";
import { LiquidateLoanForGroup } from "../application/use-cases/loans/liquidate-loan-for-group.js";
import { ListLoanPayments } from "../application/use-cases/loans/list-loan-payments.js";
import { ListLoans } from "../application/use-cases/loans/list-loans.js";
import { RegisterLoanForGroup } from "../application/use-cases/loans/register-loan-for-group.js";
import { RegisterLoanPaymentForGroup } from "../application/use-cases/loans/register-loan-payment-for-group.js";
import { RegisterLoan } from "../application/use-cases/register-loan.js";
import { CreateSettlement } from "../application/use-cases/settlements/create-settlement.js";
import { DeleteSettlement } from "../application/use-cases/settlements/delete-settlement.js";
import { GetSettlement } from "../application/use-cases/settlements/get-settlement.js";
import { ListSettlements } from "../application/use-cases/settlements/list-settlements.js";
import { GetSettlementHistory } from "../application/use-cases/settlements/get-settlement-history.js";
import { TransitionSettlement } from "../application/use-cases/settlements/transition-settlement.js";
import { SettleDebt } from "../application/use-cases/settlements/settle-debt.js";
import { UpdateSettlement } from "../application/use-cases/settlements/update-settlement.js";
import { CreateUser } from "../application/use-cases/users/create-user.js";
import { DeleteUser } from "../application/use-cases/users/delete-user.js";
import { AccountErasure } from "../application/account-erasure.js";
import { DeleteOwnAccount } from "../application/use-cases/account-recovery/delete-own-account.js";
import { GetAccountDeletionPreview } from "../application/use-cases/account-recovery/get-account-deletion-preview.js";
import { UpdateUser } from "../application/use-cases/users/update-user.js";

// Mismo valor por omision que JWT_CLOCK_TOLERANCE_SECONDS en jwt-config.
const DEFAULT_JWT_CLOCK_TOLERANCE_SECONDS = 5;

export const DEFAULT_CORS_ORIGIN = "http://localhost:3000";

export interface SessionDependencies {
    config?: SessionConfig;
    refreshThrottle?: RefreshThrottle;
    generate?: () => string;
    cookieSecure?: boolean;
    allowCredentials?: boolean;
}

export interface AuthDependencies {
    userRepository: IUserRepository;
    passwordHasher: PasswordHasher;
    tokenService: TokenService;
    loginThrottle?: LoginThrottle;
    tokenRevocations?: TokenRevocationStore;
    jwtClockToleranceSeconds?: number;
    now?: () => Date;
    sessions?: SessionDependencies;
}

export interface GoogleDependencies {
    provider: GoogleIdentityProvider;
    publicUrl: string;
    stateKey: Buffer;
    rateLimitPerIp?: number;
    attempts?: LoginAttemptStore;
}

export interface AppDependencies {
    accountRepository: IAccountRepository;
    movementRepository: IMovementRepository;
    installmentPurchaseRepository: IInstallmentPurchaseRepository;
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
    settlementEvents?: Pick<SettlementEventPublisher, "publish">;
    eventRepository: IEventRepository;
    auditLogRepository: IAuditLogRepository;
    securityAuditRepository: ISecurityAuditRepository;
    securityAuditRecorder?: SecurityAuditRecorder;
    // Clave ya resuelta por el arranque (AUDIT_SUBJECT_KEY o el secreto de firma); sin ella la huella es aleatoria por instancia.
    securityAuditSubjectKey?: string | Uint8Array;
    householdProjectionRepository: IHouseholdProjectionRepository;
    projectionRunner?: HouseholdProjectionRunner;
    eventBus?: DomainEventBus;
    realtime?: { disconnectToken(tokenId: string): void; disconnectUser?(userId: string): void };
    eventSinks?: readonly TransactionalEventSink[];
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
    // Sin `mail` las acciones de soporte responden mail_disabled; `bind` entrega el procesador a quien lo programa.
    accountSupport?: { mail?: SupportMail; bind?: (processor: AccountSupportProcessor) => void };
    feedbackThrottle?: FeedbackThrottle;
    recurringPaymentRepository: IRecurringPaymentRepository;
    refreshSessionRepository: IRefreshSessionRepository;
    accountTokenRepository: IAccountTokenRepository;
    // Sin él no sale ningún correo: las rutas responden igual.
    // La clave activa la exigencia de código para cambiar contraseña y correo.
    accountEmail?: { dispatcher: AccountEmailDispatcher; throttle?: AccountEmailThrottle; changeCodeKey?: Buffer };
    userPreferencesRepository: IUserPreferencesRepository;
    invitationThrottle?: InvitationThrottle;
    limits?: Partial<ResourceLimits>;
    // Sin ellos no hay cupo de escritura ni freno de registro.
    writeQuota?: WriteQuota;
    registerThrottle?: RegisterThrottle;
    personalDebtRepository: IPersonalDebtRepository;
    debtCollectionRepository: IDebtCollectionRepository;
    householdDebtRepository: IHouseholdDebtRepository;
    householdDebtCollectionRepository: IHouseholdDebtCollectionRepository;
    // Por defecto lo da el adaptador de deudas personales; una prueba puede sustituirlo.
    contactUsage?: ContactUsage;
    reportDataRepository: IReportDataRepository;
    // Obligatorio: un cableado olvidado debe ser un error de compilación, no un 503 en producción. La app no lo cierra.
    computePool: ComputePool;
    reportCache?: ReportCache;
    groupViewCache?: GroupViewCache;
    trustProxy?: TrustProxySetting;
    reportMaxFacts?: number;
    reportExportMaxRows?: number;
    reportExportMaxBytes?: number;
    auth: AuthDependencies;
    // Ausente: Google no está configurado y sus rutas responden 404.
    google?: GoogleDependencies;
    unitOfWork?: UnitOfWork;
    health?: HealthProbes;
    metrics?: MetricsAccess;
    cacheOutcomes?: RequestCacheOutcomes;
    corsOrigin?: string;
    bodyLimitBytes?: number;
    requestLogging?: boolean;
    now?: () => Date;
}

const isReportDownload = (path: string): boolean => path.startsWith("/api/v1/reportes/exportar/");

export function createApp(deps: AppDependencies): Express {
    const unitOfWork: UnitOfWork = deps.unitOfWork ?? directUnitOfWork;
    const requestLogging = deps.requestLogging ?? true;
    const eventBus = deps.eventBus ?? new DomainEventBus();
    // La app es el único sitio que suscribe el runner, así que no hay forma de olvidar la suscripción ni de duplicarla.
    const projectionRunner =
        deps.projectionRunner ??
        new HouseholdProjectionRunner({
            events: deps.eventRepository,
            projection: deps.householdProjectionRepository,
            unitOfWork,
        });
    eventBus.subscribe(projectionRunner);
    const domainEvents = new TransactionalDomainEventRecorder({
        events: deps.eventRepository,
        unitOfWork,
        bus: eventBus,
        // Siempre primero y fuera de deps.eventSinks: un error de cableado no puede dejar operaciones sin asiento.
        sinks: [new AuditLogSink(deps.auditLogRepository), ...(deps.eventSinks ?? [])],
        clock: deps.now,
    });

    // La misma huella con la que se escribieron las entradas permite borrarlas al eliminar una cuenta.
    const subjects = SubjectFingerprint.derive({ explicit: deps.securityAuditSubjectKey });
    const securityAudit =
        deps.securityAuditRecorder ??
        new BestEffortSecurityAuditRecorder({
            repository: deps.securityAuditRepository,
            fingerprint: subjects,
            clock: deps.now,
        });

    const app = express();
    // Sin confianza por defecto: X-Forwarded-For solo se atiende si el despliegue declara qué proxy lo pone.
    app.set("trust proxy", deps.trustProxy ?? false);

    app.use(requestContext({ logging: requestLogging }));

    applyHttpHardening(app);
    // Antes del parser y de la autenticación: sus rechazos tampoco deben guardarse en caché.
    app.use(RELEASE_NOTES_PATH, noStore);
    // Las exportaciones de reportes fijan Content-Length exacto; comprimirlas lo quitaría (el CSV sí es comprimible).
    app.use(compression({ filter: (req, res) => !isReportDownload(req.path) && compression.filter(req, res) }));

    const allowedOrigin = deps.corsOrigin ?? process.env.CORS_ORIGIN ?? DEFAULT_CORS_ORIGIN;
    const sessionDeps = deps.auth.sessions ?? {};
    const withCredentials = sessionDeps.allowCredentials === true && allowedOrigin !== "*";
    app.use(
        cors((req, callback) => {
            const origin = req.headers.origin;
            callback(null, {
                exposedHeaders: [REQUEST_ID_HEADER],
                // Credenciales solo para el origen exacto permitido: la cabecera no debe salir en otras respuestas.
                credentials: withCredentials && origin === allowedOrigin,
                origin: !origin || origin === allowedOrigin,
            });
        }),
    );
    app.use(jsonBodyParser(deps.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES));
    app.use(rebindRequestScope());
    if (deps.cacheOutcomes) app.use(cacheDiagnostics(deps.cacheOutcomes));

    const zones = new PreferencesTimeZoneResolver(deps.userPreferencesRepository);
    const limits: ResourceLimits = { ...DEFAULT_RESOURCE_LIMITS, ...deps.limits };
    const accountUseCases = {
        listAccounts: new ListAccounts(deps.accountRepository),
        getAccount: new GetAccount(deps.accountRepository),
        getAccountSummary: new GetAccountSummary(
            deps.accountRepository,
            deps.installmentPurchaseRepository,
            deps.personalDebtRepository,
            deps.now,
            zones,
        ),
        listCardCutoffs: new ListCardCutoffs(
            deps.accountRepository,
            deps.installmentPurchaseRepository,
            deps.movementRepository,
            deps.now,
            zones,
        ),
        registerCardPayment: new RegisterCardPayment(
            deps.movementRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
        ),
        listCardPayments: new ListCardPayments(deps.movementRepository, deps.accountRepository),
        createAccount: new CreateAccount(
            deps.accountRepository,
            unitOfWork,
            domainEvents,
            deps.auth.userRepository,
            limits,
        ),
        updateAccount: new UpdateAccount(deps.accountRepository, unitOfWork, domainEvents),
        deleteAccount: new DeleteAccount(
            deps.accountRepository,
            deps.movementRepository,
            deps.installmentPurchaseRepository,
            unitOfWork,
            domainEvents,
            deps.recurringPaymentRepository,
        ),
        unitOfWork,
    };
    const categoryResolver = new CategoryResolver(deps.ownCategoryRepository, deps.expenseCategoryRepository);
    const registerMovement = new RegisterMovement(
        deps.movementRepository,
        deps.accountRepository,
        unitOfWork,
        domainEvents,
        zones,
        categoryResolver,
    );
    const debtSync = new SyncDebtsForPurchase(deps.personalDebtRepository, domainEvents, deps.now);
    const debtViews = new PersonalDebtViewBuilder(deps.contactRepository, deps.accountRepository);
    const movementMarker = new MovementMarker(
        deps.personalDebtRepository,
        deps.debtCollectionRepository,
        deps.contactRepository,
    );
    const movementUseCases = {
        listAccountMovements: new ListAccountMovements(deps.movementRepository, deps.accountRepository),
        getMovement: new GetMovement(deps.movementRepository, deps.accountRepository),
        registerMovement,
        updateMovement: new UpdateMovement(
            deps.movementRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
            deps.personalDebtRepository,
            deps.recurringPaymentRepository,
            zones,
            categoryResolver,
        ),
        deleteMovement: new DeleteMovement(
            deps.movementRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
            deps.personalDebtRepository,
        ),
        unitOfWork,
        marker: movementMarker,
    };
    const installmentPurchaseUseCases = {
        createInstallmentPurchase: new CreateInstallmentPurchaseForOwner(
            deps.installmentPurchaseRepository,
            deps.accountRepository,
            deps.movementRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            zones,
            deps.auth.userRepository,
            limits,
            categoryResolver,
        ),
        previewInstallmentPurchase: new PreviewInstallmentPurchase(
            deps.accountRepository,
            deps.movementRepository,
            deps.now,
            zones,
            categoryResolver,
        ),
        editInstallmentPurchase: new EditInstallmentPurchase(
            deps.installmentPurchaseRepository,
            deps.accountRepository,
            deps.movementRepository,
            deps.personalDebtRepository,
            categoryResolver,
            deps.auth.userRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            zones,
            limits,
        ),
        changePostingDate: new ChangeInstallmentPostingDate(
            deps.installmentPurchaseRepository,
            deps.accountRepository,
            deps.movementRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            zones,
            debtSync,
            deps.auth.userRepository,
            categoryResolver,
        ),
        advanceInstallments: new AdvanceInstallmentsForOwner(
            deps.installmentPurchaseRepository,
            deps.accountRepository,
            new AdvanceInstallments(
                deps.installmentPurchaseRepository,
                deps.movementRepository,
                deps.accountRepository,
                unitOfWork,
                domainEvents,
                deps.now,
                debtSync,
            ),
            unitOfWork,
        ),
        getInstallmentPurchase: new GetInstallmentPurchase(deps.installmentPurchaseRepository, deps.accountRepository),
        listInstallmentPurchases: new ListInstallmentPurchases(
            deps.installmentPurchaseRepository,
            deps.accountRepository,
        ),
        getInstallmentPurchasesSummary: new GetInstallmentPurchasesSummary(
            deps.accountRepository,
            deps.installmentPurchaseRepository,
            deps.now,
            zones,
        ),
        cancelInstallmentPurchase: new CancelInstallmentPurchase(
            deps.installmentPurchaseRepository,
            deps.movementRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            debtSync,
        ),
        unitOfWork,
    };
    const { userRepository, passwordHasher, tokenService } = deps.auth;
    const loginThrottle =
        deps.auth.loginThrottle ?? new LoginThrottle(new MemoryLoginAttemptStore(), DEFAULT_LOGIN_RATE_LIMIT_CONFIG);
    const now = deps.auth.now ?? (() => new Date());
    const revocations = deps.auth.tokenRevocations ?? new MemoryTokenRevocationStore(() => now().getTime());
    const graceMs = (deps.auth.jwtClockToleranceSeconds ?? DEFAULT_JWT_CLOCK_TOLERANCE_SECONDS) * 1000;
    const sessionConfig = sessionDeps.config ?? DEFAULT_SESSION_CONFIG;
    // El repositorio por defecto queda fuera de la unidad de trabajo: solo sirve a apps armadas a mano en pruebas.
    const refreshSessions = deps.refreshSessionRepository;
    const sessionRevoker = new SessionRevoker(
        refreshSessions,
        revocations,
        graceMs,
        now,
        deps.realtime ? (tokenId) => deps.realtime?.disconnectToken(tokenId) : undefined,
    );
    const cookieSecure = sessionDeps.cookieSecure ?? false;
    const revokeSession = new RevokeSession(refreshSessions, sessionRevoker, unitOfWork);
    const publicRouter = createPublicRouter();
    addHealthRoutes(publicRouter, deps.health);
    if (deps.metrics) addMetricsRoutes(publicRouter, deps.metrics, deps.now);
    const accountTokens = deps.accountTokenRepository;
    const emailDispatcher = deps.accountEmail?.dispatcher ?? noopAccountEmailDispatcher;
    const emailThrottle =
        deps.accountEmail?.throttle ?? new AccountEmailThrottle(new MemoryLoginAttemptStore(() => now().getTime()));
    const verification = new VerificationSender(emailDispatcher, emailThrottle, securityAudit);
    const currentPassword = new CurrentPasswordGuard(passwordHasher, loginThrottle, securityAudit);
    const changeCodes = new ChangeCodeGuard({
        key: deps.accountEmail?.changeCodeKey,
        accountTokens,
        audit: securityAudit,
        now,
    });
    const sessionIssuer = new SessionIssuer({
        sessions: refreshSessions,
        users: userRepository,
        tokens: tokenService,
        revoker: sessionRevoker,
        config: sessionConfig,
        unitOfWork,
        now,
        generate: sessionDeps.generate,
    });
    addAuthRoutes(publicRouter, {
        registerUser: new AuditedRegisterUser(
            new RegisterUser(userRepository, passwordHasher, verification),
            securityAudit,
        ),
        loginUser: new AuditedLogin(
            new AttemptGuardedLogin(new LoginUser(userRepository, passwordHasher), loginThrottle),
            securityAudit,
        ),
        sessionIssuer,
        refreshSession: new AuditedRefresh(
            new RefreshAuthSession({
                sessions: refreshSessions,
                users: userRepository,
                tokens: tokenService,
                revoker: sessionRevoker,
                throttle:
                    sessionDeps.refreshThrottle ??
                    new RefreshThrottle(new MemoryLoginAttemptStore(), DEFAULT_REFRESH_RATE_LIMIT_CONFIG),
                config: sessionConfig,
                unitOfWork,
                now,
                generate: sessionDeps.generate,
            }),
            securityAudit,
        ),
        revokeSession,
        cookieSecure,
        registerThrottle: deps.registerThrottle,
    });
    const googleStart = deps.google && new StartGoogleFlow({ ...deps.google, now });
    addGoogleAuthRoutes(publicRouter, {
        google: deps.google &&
            googleStart && {
                start: googleStart,
                complete: new CompleteGoogleReturn(
                    new GoogleReturnReader({
                        ...deps.google,
                        throttle: new GoogleReturnThrottle(
                            deps.google.attempts ?? new MemoryLoginAttemptStore(() => now().getTime()),
                            deps.google.rateLimitPerIp ?? DEFAULT_GOOGLE_RETURN_LIMIT,
                        ),
                        now,
                    }),
                    new SignInWithGoogle({
                        users: userRepository,
                        unitOfWork,
                        verification,
                        dispatcher: emailDispatcher,
                        audit: securityAudit,
                        now,
                    }),
                    new LinkGoogle({
                        users: userRepository,
                        sessions: refreshSessions,
                        revocations,
                        unitOfWork,
                        dispatcher: emailDispatcher,
                        audit: securityAudit,
                        now,
                    }),
                ),
                sessionIssuer,
                publicUrl: deps.google.publicUrl,
                cookieSecure,
            },
    });
    addPublicCatalogRoutes(publicRouter, {
        listPublicCatalog: new ListPublicCatalog(deps.expenseCategoryRepository),
    });
    addDocsRoutes(publicRouter, { document: buildOpenApiDocument() });
    if (deps.realtime) addRealtimeRoutes(publicRouter);
    app.use(publicRouter);

    const credentialChange = {
        users: userRepository,
        accountTokens,
        revoker: sessionRevoker,
        hasher: passwordHasher,
        unitOfWork,
        dispatcher: emailDispatcher,
        audit: securityAudit,
        now,
    };
    addAccountRecoveryRoutes(publicRouter, {
        confirmEmail: new ConfirmEmail(userRepository, accountTokens, unitOfWork, emailThrottle, securityAudit, now),
        requestPasswordRecovery: new RequestPasswordRecovery(
            userRepository,
            emailDispatcher,
            emailThrottle,
            securityAudit,
        ),
        resetPassword: new ResetPassword({ ...credentialChange, throttle: emailThrottle, loginThrottle }),
    });

    const protectedRouter = createProtectedRouter(
        createAuthenticate({ tokenService, userRepository, revocations }),
        ...(deps.writeQuota ? [createWriteQuotaGuard(deps.writeQuota)] : []),
    );
    addProfileRoutes(protectedRouter, { getCurrentUser: new GetCurrentUser(userRepository) });
    addAccountGoogleRoutes(protectedRouter, {
        getAuthMethods: new GetAuthMethods(userRepository, changeCodes),
        unlinkGoogle: new UnlinkGoogle({
            users: userRepository,
            currentPassword,
            unitOfWork,
            dispatcher: emailDispatcher,
            audit: securityAudit,
        }),
        google: googleStart && {
            requestLink: new RequestGoogleLink({ users: userRepository, currentPassword, start: googleStart }),
            cookieSecure,
        },
    });
    const erasure = new AccountErasure({
        repositories: {
            users: userRepository,
            groups: deps.groupRepository,
            memberships: deps.groupMembershipRepository,
            expenses: deps.expenseRepository,
            participations: deps.expenseParticipationRepository,
            settlements: deps.settlementRepository,
            loans: deps.loanRepository,
            debts: deps.householdDebtRepository,
            householdDebts: deps.householdDebtRepository,
            accounts: deps.accountRepository,
            movements: deps.movementRepository,
            purchases: deps.installmentPurchaseRepository,
            recurringPayments: deps.recurringPaymentRepository,
            contacts: deps.contactRepository,
            personalDebts: deps.personalDebtRepository,
            debtCollections: deps.debtCollectionRepository,
            notifications: deps.notificationRepository,
            preferences: deps.userPreferencesRepository,
            feedback: deps.feedbackRepository,
            releaseNotes: deps.releaseNoteRepository,
            supportRequests: deps.supportRequestRepository,
            sessions: refreshSessions,
            accountTokens,
            expenseRequests: deps.expenseRequestRepository,
            categories: deps.ownCategoryRepository,
            events: deps.eventRepository,
            auditLogs: deps.auditLogRepository,
        },
        unitOfWork,
        revoker: sessionRevoker,
        passwords: passwordHasher,
        subjects,
        dispatcher: emailDispatcher,
        audit: securityAudit,
        now,
        onErased: (userId) => deps.realtime?.disconnectUser?.(userId),
    });
    addAccountSecurityRoutes(protectedRouter, {
        requestEmailVerification: new RequestEmailVerification(
            userRepository,
            emailDispatcher,
            emailThrottle,
            securityAudit,
        ),
        requestChangeCode: new RequestChangeCode({
            users: userRepository,
            codes: changeCodes,
            currentPassword,
            throttle: emailThrottle,
            dispatcher: emailDispatcher,
            audit: securityAudit,
        }),
        changePassword: new ChangePassword({ ...credentialChange, currentPassword, codes: changeCodes }),
        getAccountDeletionPreview: new GetAccountDeletionPreview({
            users: userRepository,
            codes: changeCodes,
            groups: deps.groupRepository,
            memberships: deps.groupMembershipRepository,
            crossBalances: deps.crossBalanceRepository,
            settlements: deps.settlementRepository,
            loans: deps.loanRepository,
            householdDebts: deps.householdDebtRepository,
        }),
        deleteOwnAccount: new DeleteOwnAccount({
            users: userRepository,
            currentPassword,
            codes: changeCodes,
            erasure,
            now,
        }),
        sessionIssuer,
        cookieSecure,
    });
    addSessionRoutes(protectedRouter, {
        logout: new Logout(revocations, graceMs, now),
        revokeSession,
        cookieSecure,
        onLogout: deps.realtime ? (tokenId) => deps.realtime?.disconnectToken(tokenId) : undefined,
    });
    addAccountRoutes(protectedRouter, accountUseCases);
    addMovementRoutes(protectedRouter, movementUseCases);
    addAllMovementsRoutes(protectedRouter, {
        listAllMovements: new ListAllMovements(deps.movementRepository, deps.accountRepository),
        getStatementCycleView: new GetStatementCycleView(
            deps.accountRepository,
            deps.movementRepository,
            deps.installmentPurchaseRepository,
            deps.recurringPaymentRepository,
            deps.personalDebtRepository,
            deps.now,
            zones,
        ),
        marker: movementMarker,
    });
    addInstallmentPurchaseRoutes(protectedRouter, installmentPurchaseUseCases);
    const {
        groupRepository: groups,
        groupMembershipRepository: memberships,
        expenseCategoryRepository: categories,
        expenseRepository: expenses,
        expenseParticipationRepository: participations,
        settlementRepository: settlements,
        settlementHistoryRepository: settlementHistory,
        budgetRepository: budgets,
        crossBalanceRepository: crossBalances,
        loanRepository: loans,
        loanPaymentRepository: loanPayments,
        investmentRepository: investments,
        investmentContributionRepository: investmentContributions,
        investmentReturnRepository: investmentReturns,
        shoppingListRepository: shoppingLists,
        householdDebtRepository: householdDebts,
        householdDebtCollectionRepository: householdDebtCollections,
    } = deps;
    const ledger = new CrossBalanceLedger(crossBalances);
    addUserRoutes(protectedRouter, {
        listUsers: new ListUsers(userRepository),
        getUser: new GetUser(userRepository),
        changeUserRole: new ChangeUserRole(userRepository, unitOfWork, { groups, memberships }, domainEvents),
        createUser: new CreateUser(new RegisterUser(userRepository, passwordHasher, verification)),
        updateUser: new UpdateUser(userRepository, unitOfWork, {
            accountTokens,
            support: { requests: deps.supportRequestRepository, events: domainEvents },
            currentPassword,
            codes: changeCodes,
            verification,
            dispatcher: emailDispatcher,
            now,
        }),
        deleteUser: new DeleteUser(erasure),
    });
    addUserPreferencesRoutes(protectedRouter, {
        getUserPreferences: new GetUserPreferences(deps.userPreferencesRepository),
        updateUserPreferences: new UpdateUserPreferences(
            deps.userPreferencesRepository,
            unitOfWork,
            domainEvents,
            deps.now,
        ),
        listCurrencies: new ListCurrencies(),
        listLocales: new ListLocales(),
        listTimeZones: new ListTimeZones(),
    });
    addGroupRoutes(protectedRouter, {
        listGroups: new ListGroups(groups, memberships),
        getGroup: new GetGroup(groups, memberships),
        createGroup: new CreateGroupForUser(groups, memberships, unitOfWork, userRepository, limits),
        updateGroup: new UpdateGroupDetails(groups, memberships, unitOfWork),
        deleteGroup: new DeleteGroup(groups, memberships, expenses, settlements, loans, unitOfWork, householdDebts),
        listMembers: new ListMembers(groups, memberships, userRepository),
        updateMemberRole: new UpdateMemberRole(groups, memberships, userRepository, unitOfWork),
        removeMember: new RemoveMember(
            groups,
            memberships,
            userRepository,
            { expenses, participations, settlements, loans, debts: householdDebts },
            unitOfWork,
        ),
    });
    const invitationSources = {
        groups,
        memberships,
        users: userRepository,
        invitations: deps.householdInvitationRepository,
    };
    const invitationThrottle =
        deps.invitationThrottle ?? new InvitationThrottle(new MemoryLoginAttemptStore(() => now().getTime()));
    addInvitationRoutes(protectedRouter, {
        createInvitation: new CreateInvitation({ ...invitationSources, unitOfWork, limits, now: deps.now }),
        listInvitations: new ListInvitations({ ...invitationSources, now: deps.now }),
        revokeInvitation: new RevokeInvitation({ ...invitationSources, unitOfWork, now: deps.now }),
        previewInvitation: new PreviewInvitation({
            ...invitationSources,
            throttle: invitationThrottle,
            now: deps.now,
        }),
        acceptInvitation: new AcceptInvitation({
            ...invitationSources,
            throttle: invitationThrottle,
            unitOfWork,
            limits,
            now: deps.now,
        }),
    });
    const loanAccess = { groups, memberships, loans };
    addLoanRoutes(protectedRouter, {
        listLoans: new ListLoans(groups, memberships, loans),
        getLoan: new GetLoan(loanAccess),
        registerLoan: new RegisterLoanForGroup(
            groups,
            memberships,
            new RegisterLoan(loans),
            ledger,
            unitOfWork,
            domainEvents,
            limits,
        ),
        liquidateLoan: new LiquidateLoanForGroup(loanAccess, loanPayments, ledger, unitOfWork, domainEvents),
        registerLoanPayment: new RegisterLoanPaymentForGroup(
            loanAccess,
            loanPayments,
            ledger,
            unitOfWork,
            domainEvents,
        ),
        listLoanPayments: new ListLoanPayments(loanAccess, loanPayments),
    });
    const debtAccess = { groups, memberships, debts: householdDebts };
    const debtNotifier = new HouseholdDebtNotifier(deps.notificationRepository, userRepository);
    const debtActions = { access: debtAccess, ledger, notifier: debtNotifier, unitOfWork, domainEvents, now: deps.now };
    const investmentAccess = { groups, memberships, investments };
    addInvestmentRoutes(protectedRouter, {
        listInvestments: new ListInvestments(groups, memberships, investments),
        getInvestment: new GetInvestment(investmentAccess),
        createInvestment: new CreateInvestmentForGroup(
            groups,
            memberships,
            investments,
            unitOfWork,
            domainEvents,
            limits,
        ),
        registerContribution: new RegisterContributionForGroup(
            investmentAccess,
            investmentContributions,
            deps.movementRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
        ),
        listContributions: new ListInvestmentContributions(investmentAccess, investmentContributions),
        registerReturn: new RegisterInvestmentReturn(investmentAccess, investmentReturns, unitOfWork, domainEvents),
        listReturns: new ListInvestmentReturns(investmentAccess, investmentReturns),
    });
    const shoppingListAccess = { groups, memberships, shoppingLists };
    addShoppingListRoutes(protectedRouter, {
        listShoppingLists: new ListShoppingLists(groups, memberships, shoppingLists),
        getShoppingList: new GetShoppingList(shoppingListAccess),
        createShoppingList: new CreateShoppingListForGroup(
            groups,
            memberships,
            shoppingLists,
            unitOfWork,
            domainEvents,
            limits,
        ),
        addItem: new AddShoppingListItem(shoppingListAccess, unitOfWork, domainEvents, limits),
        listItems: new ListShoppingListItems(shoppingListAccess),
        purchaseItem: new PurchaseShoppingListItem(shoppingListAccess, unitOfWork, domainEvents),
    });
    const contactUsage = deps.contactUsage ?? new PersonalDebtContactUsage(deps.personalDebtRepository);
    addRecurringPaymentRoutes(protectedRouter, {
        listRecurringPayments: new ListRecurringPayments(
            deps.recurringPaymentRepository,
            deps.accountRepository,
            deps.now,
            zones,
        ),
        getRecurringPayment: new GetRecurringPayment(deps.recurringPaymentRepository, deps.now, zones),
        createRecurringPayment: new CreateRecurringPayment(
            deps.recurringPaymentRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            zones,
            limits,
            categoryResolver,
        ),
        updateRecurringPayment: new UpdateRecurringPayment(
            deps.recurringPaymentRepository,
            deps.accountRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            zones,
            categoryResolver,
        ),
        deleteRecurringPayment: new DeleteRecurringPayment(deps.recurringPaymentRepository, unitOfWork, domainEvents),
        listOccurrences: new ListRecurringPaymentOccurrences(
            deps.recurringPaymentRepository,
            deps.accountRepository,
            deps.now,
            zones,
        ),
        confirmRecurringPayment: new ConfirmRecurringPayment(
            deps.recurringPaymentRepository,
            deps.accountRepository,
            registerMovement,
            unitOfWork,
            deps.now,
            zones,
        ),
    });
    const support = {
        requests: deps.supportRequestRepository,
        users: userRepository,
        accountTokens,
        unitOfWork,
        events: domainEvents,
        now,
    };
    const supportProcessor = new AccountSupportProcessor({
        ...support,
        revoker: sessionRevoker,
        mail: deps.accountSupport?.mail,
        onApplied: (userId) => deps.realtime?.disconnectUser?.(userId),
    });
    deps.accountSupport?.bind?.(supportProcessor);
    const supportActions = {
        ...support,
        mailEnabled: deps.accountSupport?.mail !== undefined,
        onQueued: () => {
            supportProcessor.kick();
        },
    };
    const cancelEmailChange = new CancelEmailChange({ ...support, throttle: emailThrottle, audit: securityAudit });
    addEmailChangeRoutes(publicRouter, {
        confirmEmailChange: new ConfirmEmailChange({
            ...supportActions,
            throttle: emailThrottle,
            audit: securityAudit,
        }),
        cancelEmailChange,
    });
    addOwnEmailChangeRoutes(protectedRouter, {
        getOwnEmailChange: new GetOwnEmailChange(deps.supportRequestRepository),
        cancelEmailChange,
    });
    addSupportRoutes(protectedRouter, {
        getSupportAccount: new GetSupportAccount(
            deps.supportRequestRepository,
            userRepository,
            supportActions.mailEnabled,
        ),
        listSupportRequests: new ListSupportRequests(deps.supportRequestRepository, userRepository),
        sendPasswordLink: new SendSupportPasswordLink(supportActions),
        requestEmailChange: new RequestEmailChange({ ...supportActions, currentPassword }),
        cancelEmailChange,
    });
    const feedbackClock = deps.now ?? (() => new Date());
    addFeedbackRoutes(protectedRouter, {
        sendFeedback: new SendFeedback({
            feedback: deps.feedbackRepository,
            users: userRepository,
            throttle: deps.feedbackThrottle ?? new FeedbackThrottle(new MemoryLoginAttemptStore(() => now().getTime())),
            unitOfWork,
            now: feedbackClock,
        }),
        listFeedback: new ListFeedback(deps.feedbackRepository, userRepository),
        updateFeedbackStatus: new UpdateFeedbackStatus({
            feedback: deps.feedbackRepository,
            users: userRepository,
            unitOfWork,
            now: feedbackClock,
        }),
    });
    const releaseNoteClock = deps.now ?? (() => new Date());
    const releaseNotes = { notes: deps.releaseNoteRepository, unitOfWork, now: releaseNoteClock };
    addReleaseNoteRoutes(protectedRouter, {
        listReleaseNotes: new ListReleaseNotes(deps.releaseNoteRepository),
        listPendingReleaseNotes: new ListPendingReleaseNotes(deps.releaseNoteRepository, userRepository),
        markReleaseNotesSeen: new MarkReleaseNotesSeen({ ...releaseNotes, users: userRepository }),
        listManagedReleaseNotes: new ListManagedReleaseNotes(deps.releaseNoteRepository),
        createReleaseNote: new CreateReleaseNote(releaseNotes),
        updateReleaseNote: new UpdateReleaseNote(releaseNotes),
        deleteReleaseNote: new DeleteReleaseNote({ ...releaseNotes, notifications: deps.notificationRepository }),
    });
    addContactRoutes(protectedRouter, {
        listContacts: new ListContacts(deps.contactRepository),
        getContact: new GetContact(deps.contactRepository),
        createContact: new CreateContact(deps.contactRepository, unitOfWork, domainEvents, limits),
        updateContact: new UpdateContact(deps.contactRepository, unitOfWork, domainEvents, contactUsage),
        archiveContact: new ArchiveContact(deps.contactRepository, unitOfWork, domainEvents, contactUsage),
        restoreContact: new RestoreContact(deps.contactRepository, unitOfWork, domainEvents, limits),
        deleteContact: new DeleteContact(deps.contactRepository, unitOfWork, domainEvents, contactUsage),
    });
    const registerDebtCollection = new RegisterDebtCollection(
        deps.personalDebtRepository,
        deps.debtCollectionRepository,
        deps.contactRepository,
        deps.accountRepository,
        deps.movementRepository,
        new RecordCollectionIncome(registerMovement),
        unitOfWork,
        domainEvents,
        deps.now,
        limits,
    );
    addPersonalDebtRoutes(protectedRouter, {
        createPersonalDebt: new CreatePersonalDebt(
            deps.personalDebtRepository,
            deps.contactRepository,
            deps.accountRepository,
            deps.movementRepository,
            deps.installmentPurchaseRepository,
            registerMovement,
            unitOfWork,
            domainEvents,
            deps.now,
            limits,
            zones,
        ),
        registerDebtCollection,
        getContactReceivable: new GetContactReceivable(
            deps.personalDebtRepository,
            deps.contactRepository,
            deps.accountRepository,
            deps.now,
            zones,
        ),
        collectContactDebts: new CollectContactDebts(
            deps.personalDebtRepository,
            deps.debtCollectionRepository,
            deps.contactRepository,
            deps.accountRepository,
            deps.movementRepository,
            registerDebtCollection,
            unitOfWork,
            deps.now,
            zones,
        ),
        cancelPersonalDebt: new CancelPersonalDebt(deps.personalDebtRepository, unitOfWork, domainEvents, deps.now),
        setDebtDueDate: new SetPersonalDebtDueDate(
            deps.personalDebtRepository,
            unitOfWork,
            domainEvents,
            deps.now,
            zones,
        ),
        getPersonalDebt: new GetPersonalDebt(
            deps.personalDebtRepository,
            deps.contactRepository,
            deps.accountRepository,
        ),
        listPersonalDebts: new ListPersonalDebts(
            deps.personalDebtRepository,
            deps.contactRepository,
            deps.accountRepository,
        ),
        listDebtCollections: new ListDebtCollections(
            deps.personalDebtRepository,
            deps.debtCollectionRepository,
            deps.movementRepository,
        ),
        getDebtSummary: new GetDebtSummary(deps.personalDebtRepository, deps.contactRepository, deps.accountRepository),
        views: debtViews,
    });
    const groupViews = deps.groupViewCache ?? passThroughGroupViewCache;
    addGroupBalanceRoutes(protectedRouter, {
        getGroupBalance: new GetGroupBalance(groups, memberships, crossBalances, groupViews),
        getGroupNetBalances: new GetGroupNetBalances(groups, memberships, crossBalances, groupViews),
        getGroupDebts: new GetGroupDebts(groups, memberships, crossBalances, groupViews),
        getGroupLedger: new GetGroupLedgerPage({
            groups,
            memberships,
            ledger: new GetGroupLedger(expenses, participations, loans),
            views: groupViews,
        }),
    });
    const myShareSources = {
        groups,
        memberships,
        crossBalances,
        expenses,
        participations,
        loans,
        loanPayments,
        debts: householdDebts,
        collections: householdDebtCollections,
        settlements,
        shoppingLists,
    };
    addMyShareRoutes(protectedRouter, {
        getMyShare: new GetMyShare(myShareSources, deps.now),
        getMyShareDetail: new GetMyShareDetail(myShareSources),
    });
    addDashboardRoutes(protectedRouter, {
        getDashboardSummary: new GetDashboardSummary(
            {
                accounts: deps.accountRepository,
                installments: deps.installmentPurchaseRepository,
                debts: deps.personalDebtRepository,
                users: userRepository,
                myShare: myShareSources,
                cardCutoffs: accountUseCases.listCardCutoffs,
                debtSummary: new GetDebtSummary(
                    deps.personalDebtRepository,
                    deps.contactRepository,
                    deps.accountRepository,
                ),
                allMovements: new ListAllMovements(deps.movementRepository, deps.accountRepository),
                occurrences: new ListRecurringPaymentOccurrences(
                    deps.recurringPaymentRepository,
                    deps.accountRepository,
                    deps.now,
                    zones,
                ),
            },
            deps.now,
            zones,
        ),
        marker: movementMarker,
    });
    addCategoryRoutes(protectedRouter, {
        listCategories: new ListCategories(categories),
        getCategory: new GetCategory(categories),
    });
    const ownCategories = deps.ownCategoryRepository;
    const scopedCategoryUseCases = (access: CategoryAccess) => ({
        list: new ListScopedCategories(access, categoryResolver, limits),
        create: new CreateScopedCategory(access, categoryResolver, ownCategories, unitOfWork, deps.now, limits),
        rename: new RenameScopedCategory(access, categoryResolver, ownCategories, unitOfWork, deps.now),
        archive: new ArchiveScopedCategory(access, categoryResolver, ownCategories, unitOfWork, deps.now),
        restore: new RestoreScopedCategory(access, categoryResolver, ownCategories, unitOfWork, deps.now, limits),
    });
    addHouseholdCategoryRoutes(
        protectedRouter,
        scopedCategoryUseCases(new HouseholdCategoryAccess(groups, memberships, budgets)),
    );
    addPersonalCategoryRoutes(
        protectedRouter,
        scopedCategoryUseCases(
            new PersonalCategoryAccess(
                userRepository,
                deps.recurringPaymentRepository,
                deps.accountRepository,
                deps.installmentPurchaseRepository,
            ),
        ),
    );
    const expenseAccess = { groups, memberships, expenses, debts: householdDebts, shoppingLists };
    const createExpense = new CreateExpenseForGroup(
        groups,
        memberships,
        categoryResolver,
        new CreateExpense(expenses, participations, ledger, unitOfWork),
        unitOfWork,
        domainEvents,
        shoppingLists,
        { requests: deps.expenseRequestRepository, expenses, participations },
    );
    addExpenseRoutes(protectedRouter, {
        listExpenses: new ListExpenses(groups, memberships, expenses, participations, deps.now, zones),
        getExpense: new GetExpense(expenseAccess, participations),
        createExpense,
        splitExpense: new SplitExpense(createExpense),
        updateExpense: new UpdateExpense(
            expenseAccess,
            categoryResolver,
            participations,
            ledger,
            unitOfWork,
            domainEvents,
        ),
        deleteExpense: new DeleteExpense(expenseAccess, participations, ledger, unitOfWork, domainEvents),
        expenseDebts: new ExpenseDebtViews(memberships, householdDebts),
        categories: categoryResolver,
    });
    addHouseholdDebtRoutes(protectedRouter, {
        createHouseholdDebt: new CreateHouseholdDebt(
            groups,
            memberships,
            expenses,
            participations,
            householdDebts,
            createExpense,
            ledger,
            debtNotifier,
            unitOfWork,
            domainEvents,
            deps.now,
            limits,
            zones,
        ),
        registerCollection: new RegisterHouseholdDebtCollection(
            debtAccess,
            householdDebtCollections,
            ledger,
            debtNotifier,
            unitOfWork,
            domainEvents,
            deps.now,
            limits,
        ),
        disputeDebt: new DisputeHouseholdDebt(debtActions),
        withdrawDispute: new WithdrawHouseholdDebtDispute(debtActions),
        resolveDispute: new ResolveHouseholdDebtDispute(debtActions),
        cancelDebt: new CancelHouseholdDebt(debtActions),
        setDebtDueDate: new SetHouseholdDebtDueDate(debtActions, zones),
        getDebt: new GetHouseholdDebt(debtAccess),
        listDebts: new ListHouseholdDebts(groups, memberships, householdDebts),
        listCollections: new ListHouseholdDebtCollections(debtAccess, householdDebtCollections),
        getSummary: new GetHouseholdDebtSummary(groups, memberships, householdDebts),
    });
    const participationAccess = { ...expenseAccess, participations };
    addParticipationRoutes(protectedRouter, {
        listParticipations: new ListParticipations(expenseAccess, participations),
        getParticipation: new GetParticipation(participationAccess),
        createParticipation: new CreateParticipation(participationAccess, ledger, unitOfWork, domainEvents),
        updateParticipation: new UpdateParticipation(participationAccess, ledger, unitOfWork, domainEvents),
        deleteParticipation: new DeleteParticipation(participationAccess, ledger, unitOfWork, domainEvents),
    });
    const settlementAccess = { groups, memberships, settlements };
    addSettlementRoutes(protectedRouter, {
        listSettlements: new ListSettlements(groups, memberships, settlements),
        getSettlement: new GetSettlement(settlementAccess),
        createSettlement: new CreateSettlement(
            groups,
            memberships,
            settlements,
            settlementHistory,
            unitOfWork,
            ledger,
            deps.settlementEvents,
            domainEvents,
        ),
        updateSettlement: new UpdateSettlement(settlementAccess, unitOfWork, ledger, domainEvents),
        deleteSettlement: new DeleteSettlement(settlementAccess, unitOfWork, domainEvents),
        settleDebt: new SettleDebt(
            groups,
            memberships,
            settlements,
            settlementHistory,
            ledger,
            unitOfWork,
            deps.settlementEvents,
            domainEvents,
        ),
        transitionSettlement: new TransitionSettlement(
            settlementAccess,
            settlementHistory,
            ledger,
            unitOfWork,
            undefined,
            deps.settlementEvents,
            domainEvents,
        ),
        getSettlementHistory: new GetSettlementHistory(settlementAccess, settlementHistory),
    });
    const releaseNotifications = new MaterializeReleaseNotifications({
        notes: deps.releaseNoteRepository,
        notifications: deps.notificationRepository,
        users: userRepository,
        unitOfWork,
    });
    addNotificationRoutes(protectedRouter, {
        listNotifications: new ListNotifications(deps.notificationRepository, releaseNotifications),
        countUnreadNotifications: new CountUnreadNotifications(deps.notificationRepository, releaseNotifications),
        getNotification: new GetNotification(deps.notificationRepository),
        markNotificationRead: new MarkNotificationRead(deps.notificationRepository, deps.now),
        markAllNotificationsRead: new MarkAllNotificationsRead(deps.notificationRepository, deps.now),
    });
    addEventRoutes(protectedRouter, {
        listDomainEvents: new ListDomainEvents(deps.eventRepository, groups, memberships),
    });
    addHouseholdSummaryRoutes(protectedRouter, {
        getHouseholdSummary: new GetHouseholdSummary(
            groups,
            memberships,
            deps.householdProjectionRepository,
            deps.eventRepository,
        ),
        categories: categoryResolver,
    });
    addAuditLogRoutes(protectedRouter, { listAuditLogs: new ListAuditLogs(deps.auditLogRepository, memberships) });
    addBudgetRoutes(protectedRouter, {
        listBudgets: new ListBudgets(groups, memberships, budgets, deps.now, zones),
        createBudget: new CreateBudget(groups, memberships, categoryResolver, budgets, unitOfWork, deps.now, limits),
    });
    const reportAccess = {
        groups,
        memberships,
        reportData: deps.reportDataRepository,
        computePool: deps.computePool,
        reportCache: deps.reportCache,
        maxFacts: deps.reportMaxFacts,
    };
    const getBalanceReport = new GetBalanceReport({
        ...reportAccess,
        crossBalances,
        accounts: deps.accountRepository,
        installments: deps.installmentPurchaseRepository,
        debts: deps.personalDebtRepository,
        householdDebts,
        now: deps.now,
    });
    const getDistributionReport = new GetDistributionReport({
        ...reportAccess,
        accounts: deps.accountRepository,
        categories: categoryResolver,
    });
    const getBudgetReport = new GetBudgetReport({ ...reportAccess, budgets, categories: categoryResolver });
    const getAnalyticsReport = new GetAnalyticsReport({ ...reportAccess, crossBalances, now: deps.now, zones });
    addReportRoutes(protectedRouter, {
        getBalanceReport,
        getDistributionReport,
        getBudgetReport,
        getAnalyticsReport,
        getMonthlyReport: new GetMonthlyReport({
            accounts: deps.accountRepository,
            groups,
            memberships,
            reportData: deps.reportDataRepository,
            installmentPurchases: deps.installmentPurchaseRepository,
            maxFacts: deps.reportMaxFacts,
            now: deps.now,
            zones,
            categories: categoryResolver,
        }),
        exportExecutiveReport: new ExportExecutiveReport({
            groups,
            memberships,
            users: userRepository,
            balance: getBalanceReport,
            distribution: getDistributionReport,
            budget: getBudgetReport,
            analytics: getAnalyticsReport,
            computePool: deps.computePool,
            maxRows: deps.reportExportMaxRows,
            maxBytes: deps.reportExportMaxBytes,
            now: deps.now,
            zones,
        }),
        now: deps.now,
        zones,
    });
    addLimitsRoutes(protectedRouter, {
        getUserLimits: new GetUserLimits({
            accounts: deps.accountRepository,
            groups,
            purchases: deps.installmentPurchaseRepository,
            contacts: deps.contactRepository,
            recurringPayments: deps.recurringPaymentRepository,
            personalDebts: deps.personalDebtRepository,
            categories: categoryResolver,
            ownCategories: deps.ownCategoryRepository,
            writeQuota: deps.writeQuota,
            limits,
        }),
        getHouseholdLimits: new GetHouseholdLimits({
            categories: categoryResolver,
            ownCategories,
            groups,
            memberships,
            users: userRepository,
            budgets,
            shoppingLists,
            loans,
            investments,
            householdDebts,
            invitations: deps.householdInvitationRepository,
            limits,
            now: deps.now,
        }),
    });
    app.use(protectedRouter);

    app.use(notFoundHandler);
    app.use(createErrorHandler({ securityAudit }));

    return app;
}
