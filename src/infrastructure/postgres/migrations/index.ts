import { CreateUsers1793786400000 } from "./1793786400000-create-users.js";
import { AddUserRole1793786460000 } from "./1793786460000-add-user-role.js";
import { CreateFinanceCore1793786520000 } from "./1793786520000-create-finance-core.js";
import { UseHouseholdRoles1793786580000 } from "./1793786580000-use-household-roles.js";
import { CreateHouseholdGroups1793786640000 } from "./1793786640000-create-household-groups.js";
import { CreateExpenseCatalog1793786700000 } from "./1793786700000-create-expense-catalog.js";
import { CreateExpensesAndSettlements1793786760000 } from "./1793786760000-create-expenses-and-settlements.js";
import { CreateBudgets1793786820000 } from "./1793786820000-create-budgets.js";
import { CreateCrossBalances1793786880000 } from "./1793786880000-create-cross-balances.js";
import { CreateSettlementHistory1793786940000 } from "./1793786940000-create-settlement-history.js";
import { CreateNotifications1793787000000 } from "./1793787000000-create-notifications.js";
import { CreateDomainEvents1793787060000 } from "./1793787060000-create-domain-events.js";
import { CreateAuditLogs1793787120000 } from "./1793787120000-create-audit-logs.js";
import { CreateHouseholdProjection1793787180000 } from "./1793787180000-create-household-projection.js";
import { AddSecurityAuditToAuditLogs1793787240000 } from "./1793787240000-add-security-audit-to-audit-logs.js";
import { AddReportIndexes1793787300000 } from "./1793787300000-add-report-indexes.js";
import { AddExpenseFolio1793787360000 } from "./1793787360000-add-expense-folio.js";
import { CreateLoans1793787420000 } from "./1793787420000-create-loans.js";
import { CreateInvestments1793787480000 } from "./1793787480000-create-investments.js";
import { CreateShoppingLists1793787540000 } from "./1793787540000-create-shopping-lists.js";
import { CardCutoffNotifications1793787600000 } from "./1793787600000-card-cutoff-notifications.js";
import { MovementsAccountDateIndexes1793787660000 } from "./1793787660000-movements-account-date-indexes.js";
import { CardPaymentDueDays1793787720000 } from "./1793787720000-card-payment-due-days.js";
import { InstallmentsAutoCharge1793787780000 } from "./1793787780000-installments-auto-charge.js";
import { InstallmentPartialCredit1793787840000 } from "./1793787840000-installment-partial-credit.js";
import { CreateContacts1793787900000 } from "./1793787900000-create-contacts.js";
import { CreatePersonalDebts1793787960000 } from "./1793787960000-create-personal-debts.js";
import { CreateHouseholdDebts1793788080000 } from "./1793788080000-create-household-debts.js";
import { AddExpenseShoppingList1793788140000 } from "./1793788140000-add-expense-shopping-list.js";
import { RecurringPayments1793788200000 } from "./1793788200000-recurring-payments.js";
import { SessionRefresh1793788260000 } from "./1793788260000-session-refresh.js";
import { UserPreferences1793788320000 } from "./1793788320000-user-preferences.js";
import { CreateExpenseRequests1793788380000 } from "./1793788380000-create-expense-requests.js";
import { AccountRecovery1793788440000 } from "./1793788440000-account-recovery.js";
import { AccountChangeCode1793788500000 } from "./1793788500000-account-change-code.js";
import { AccountDeletion1793788560000 } from "./1793788560000-account-deletion.js";
import { SpanishMovementDescriptions1793788620000 } from "./1793788620000-spanish-movement-descriptions.js";
import { InstallmentsCycleStart1793788680000 } from "./1793788680000-installments-cycle-start.js";
import { InstallmentPostingDate1793788740000 } from "./1793788740000-installment-posting-date.js";
import { GoogleSignIn1793788800000 } from "./1793788800000-google-sign-in.js";
import { SystemAdminRole1793788860000 } from "./1793788860000-system-admin-role.js";
import { CreateUserFeedback1793788920000 } from "./1793788920000-create-user-feedback.js";
import { AccountSupport1793788980000 } from "./1793788980000-account-support.js";
import { CreateHouseholdInvitations1793789040000 } from "./1793789040000-create-household-invitations.js";
import { PaymentReminders1793789100000 } from "./1793789100000-payment-reminders.js";
import { EditableCategories1793789160000 } from "./1793789160000-editable-categories.js";
import { InstallmentPurchaseEdit1793789220000 } from "./1793789220000-installment-purchase-edit.js";
import { CreateReleaseNotes1793789280000 } from "./1793789280000-create-release-notes.js";
import { LoadReleaseNotesHistory1793789340000 } from "./1793789340000-load-release-notes-history.js";
import { ReleaseNoteNotifications1793789400000 } from "./1793789400000-release-note-notifications.js";

export const migrations = [
    CreateUsers1793786400000,
    AddUserRole1793786460000,
    CreateFinanceCore1793786520000,
    UseHouseholdRoles1793786580000,
    CreateHouseholdGroups1793786640000,
    CreateExpenseCatalog1793786700000,
    CreateExpensesAndSettlements1793786760000,
    CreateBudgets1793786820000,
    CreateCrossBalances1793786880000,
    CreateSettlementHistory1793786940000,
    CreateNotifications1793787000000,
    CreateDomainEvents1793787060000,
    CreateAuditLogs1793787120000,
    CreateHouseholdProjection1793787180000,
    AddSecurityAuditToAuditLogs1793787240000,
    AddReportIndexes1793787300000,
    AddExpenseFolio1793787360000,
    CreateLoans1793787420000,
    CreateInvestments1793787480000,
    CreateShoppingLists1793787540000,
    CardCutoffNotifications1793787600000,
    MovementsAccountDateIndexes1793787660000,
    CardPaymentDueDays1793787720000,
    InstallmentsAutoCharge1793787780000,
    InstallmentPartialCredit1793787840000,
    CreateContacts1793787900000,
    CreatePersonalDebts1793787960000,
    CreateHouseholdDebts1793788080000,
    AddExpenseShoppingList1793788140000,
    RecurringPayments1793788200000,
    SessionRefresh1793788260000,
    UserPreferences1793788320000,
    CreateExpenseRequests1793788380000,
    AccountRecovery1793788440000,
    AccountChangeCode1793788500000,
    AccountDeletion1793788560000,
    SpanishMovementDescriptions1793788620000,
    InstallmentsCycleStart1793788680000,
    InstallmentPostingDate1793788740000,
    GoogleSignIn1793788800000,
    SystemAdminRole1793788860000,
    CreateUserFeedback1793788920000,
    AccountSupport1793788980000,
    CreateHouseholdInvitations1793789040000,
    PaymentReminders1793789100000,
    EditableCategories1793789160000,
    InstallmentPurchaseEdit1793789220000,
    CreateReleaseNotes1793789280000,
    LoadReleaseNotesHistory1793789340000,
    ReleaseNoteNotifications1793789400000,
];
