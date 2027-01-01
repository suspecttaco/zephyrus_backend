import { accountSchema } from "./account-schema.js";
import { accountTokenSchema } from "./account-token-schema.js";
import { auditLogSchema } from "./audit-log-schema.js";
import { budgetSchema } from "./budget-schema.js";
import { contactSchema } from "./contact-schema.js";
import { recurringPaymentSchema } from "./recurring-payment-schema.js";
import { refreshSessionSchema } from "./refresh-session-schema.js";
import { debtCollectionSchema } from "./debt-collection-schema.js";
import { householdDebtCollectionSchema } from "./household-debt-collection-schema.js";
import { householdDebtSchema } from "./household-debt-schema.js";
import { personalDebtSchema } from "./personal-debt-schema.js";
import { crossBalanceSchema } from "./cross-balance-schema.js";
import { domainEventSchema } from "./domain-event-schema.js";
import { expenseCategorySchema } from "./expense-category-schema.js";
import { expenseParticipationSchema } from "./expense-participation-schema.js";
import { expenseRequestSchema } from "./expense-request-schema.js";
import { expenseSchema } from "./expense-schema.js";
import { feedbackSchema } from "./feedback-schema.js";
import { groupMembershipSchema } from "./group-membership-schema.js";
import { groupSchema } from "./group-schema.js";
import { householdInvitationSchema } from "./household-invitation-schema.js";
import { installmentPurchaseSchema } from "./installment-purchase-schema.js";
import { investmentContributionSchema } from "./investment-contribution-schema.js";
import { investmentReturnSchema } from "./investment-return-schema.js";
import { investmentSchema } from "./investment-schema.js";
import { shoppingListItemSchema } from "./shopping-list-item-schema.js";
import { shoppingListSchema } from "./shopping-list-schema.js";
import { loanPaymentSchema } from "./loan-payment-schema.js";
import { loanSchema } from "./loan-schema.js";
import { movementSchema } from "./movement-schema.js";
import { notificationSchema } from "./notification-schema.js";
import { ownCategorySchema } from "./own-category-schema.js";
import { projectedExpenseSchema, projectedSettlementSchema, projectionCheckpointSchema } from "./projection-schemas.js";
import { settlementHistorySchema } from "./settlement-history-schema.js";
import { settlementSchema } from "./settlement-schema.js";
import { releaseNoteSchema, releaseNoteSeenSchema } from "./release-note-schema.js";
import { supportRequestSchema } from "./support-request-schema.js";
import { userPreferencesSchema } from "./user-preferences-schema.js";
import { userSchema } from "./user-schema.js";

export {
    accountSchema,
    accountTokenSchema,
    auditLogSchema,
    budgetSchema,
    contactSchema,
    recurringPaymentSchema,
    refreshSessionSchema,
    debtCollectionSchema,
    householdDebtCollectionSchema,
    householdDebtSchema,
    personalDebtSchema,
    crossBalanceSchema,
    domainEventSchema,
    expenseCategorySchema,
    expenseParticipationSchema,
    expenseRequestSchema,
    expenseSchema,
    feedbackSchema,
    groupMembershipSchema,
    groupSchema,
    householdInvitationSchema,
    installmentPurchaseSchema,
    investmentContributionSchema,
    investmentReturnSchema,
    investmentSchema,
    loanPaymentSchema,
    loanSchema,
    movementSchema,
    notificationSchema,
    ownCategorySchema,
    projectedExpenseSchema,
    projectedSettlementSchema,
    projectionCheckpointSchema,
    releaseNoteSchema,
    releaseNoteSeenSchema,
    settlementHistorySchema,
    settlementSchema,
    shoppingListItemSchema,
    shoppingListSchema,
    supportRequestSchema,
    userPreferencesSchema,
    userSchema,
};
export type { AccountRow } from "./account-schema.js";
export type { AccountTokenRow } from "./account-token-schema.js";
export type { AuditLogRow } from "./audit-log-schema.js";
export type { BudgetRow } from "./budget-schema.js";
export type { ContactRow } from "./contact-schema.js";
export type { RecurringPaymentRow } from "./recurring-payment-schema.js";
export type { DebtCollectionRow } from "./debt-collection-schema.js";
export type { HouseholdDebtCollectionRow } from "./household-debt-collection-schema.js";
export type { HouseholdDebtRow } from "./household-debt-schema.js";
export type { PersonalDebtRow } from "./personal-debt-schema.js";
export type { CrossBalanceRow } from "./cross-balance-schema.js";
export type { DomainEventRow } from "./domain-event-schema.js";
export type { ExpenseCategoryRow } from "./expense-category-schema.js";
export type { ExpenseParticipationRow } from "./expense-participation-schema.js";
export type { ExpenseRequestRow } from "./expense-request-schema.js";
export type { ExpenseRow } from "./expense-schema.js";
export type { FeedbackRow } from "./feedback-schema.js";
export type { GroupMembershipRow } from "./group-membership-schema.js";
export type { GroupRow } from "./group-schema.js";
export type { HouseholdInvitationRow } from "./household-invitation-schema.js";
export type { InstallmentPurchaseRow } from "./installment-purchase-schema.js";
export type { InvestmentContributionRow } from "./investment-contribution-schema.js";
export type { InvestmentReturnRow } from "./investment-return-schema.js";
export type { InvestmentRow } from "./investment-schema.js";
export type { LoanPaymentRow } from "./loan-payment-schema.js";
export type { LoanRow } from "./loan-schema.js";
export type { MovementRow } from "./movement-schema.js";
export type { OwnCategoryRow } from "./own-category-schema.js";
export type { NotificationRow } from "./notification-schema.js";
export type { ProjectedExpenseRow, ProjectedSettlementRow, ProjectionCheckpointRow } from "./projection-schemas.js";
export type { SettlementHistoryRow } from "./settlement-history-schema.js";
export type { SettlementRow } from "./settlement-schema.js";
export type { ShoppingListItemRow } from "./shopping-list-item-schema.js";
export type { ShoppingListRow } from "./shopping-list-schema.js";
export type { ReleaseNoteRow, ReleaseNoteSeenRow } from "./release-note-schema.js";
export type { SupportRequestRow } from "./support-request-schema.js";
export type { RefreshSessionRow } from "./refresh-session-schema.js";
export type { UserPreferencesRow } from "./user-preferences-schema.js";
export type { UserRow } from "./user-schema.js";

export const entitySchemas = [
    userSchema,
    accountSchema,
    installmentPurchaseSchema,
    movementSchema,
    groupSchema,
    groupMembershipSchema,
    expenseCategorySchema,
    expenseSchema,
    expenseParticipationSchema,
    expenseRequestSchema,
    settlementSchema,
    budgetSchema,
    crossBalanceSchema,
    loanSchema,
    loanPaymentSchema,
    investmentSchema,
    investmentContributionSchema,
    investmentReturnSchema,
    shoppingListSchema,
    shoppingListItemSchema,
    contactSchema,
    feedbackSchema,
    recurringPaymentSchema,
    refreshSessionSchema,
    accountTokenSchema,
    userPreferencesSchema,
    debtCollectionSchema,
    personalDebtSchema,
    householdDebtSchema,
    householdDebtCollectionSchema,
    settlementHistorySchema,
    notificationSchema,
    domainEventSchema,
    auditLogSchema,
    projectedExpenseSchema,
    projectedSettlementSchema,
    projectionCheckpointSchema,
    supportRequestSchema,
    householdInvitationSchema,
    ownCategorySchema,
    releaseNoteSchema,
    releaseNoteSeenSchema,
];
