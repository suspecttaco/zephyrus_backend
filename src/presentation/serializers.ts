import type { ReleaseNote } from "../domain/entities/release-note.js";
import type { PendingReleaseNotes } from "../domain/repositories/release-note-repository.js";
import type { HouseholdInvitation, InvitationRole } from "../domain/entities/household-invitation.js";
import type { InvitationView } from "../application/use-cases/invitations/list-invitations.js";
import type { InvitationPreview } from "../application/use-cases/invitations/preview-invitation.js";
import type { SupportAccountView } from "../application/use-cases/support/get-support-account.js";
import type { SupportRequestView } from "../application/use-cases/support/support-request-view.js";
import type { GroupView } from "../application/use-cases/groups/group-view.js";
import type { MemberView } from "../application/use-cases/members/member-view.js";
import type { DashboardSummary } from "../application/use-cases/dashboard/dashboard-types.js";
import type { MyShareLine } from "../domain/my-share.js";
import type { MyShareSummary } from "../application/use-cases/my-share/get-my-share.js";
import { civilToIso } from "../domain/civil-date.js";
import type { RecurringOccurrence } from "../application/use-cases/recurring-payments/list-recurring-payment-occurrences.js";
import type { RecurringPaymentConfirmation } from "../application/use-cases/recurring-payments/confirm-recurring-payment.js";
import type { RecurringPaymentView } from "../application/use-cases/recurring-payments/recurring-payment-rules.js";
import type { MovementTotalsView } from "../application/movement-totals.js";
import type { Posting } from "../application/posting-info.js";
import type {
    CycleMovement,
    CycleTotals,
    ProjectedItem,
    StatementCycleView,
} from "../application/use-cases/get-statement-cycle-view.js";
import { formatFolio } from "../domain/expense-folio.js";
import type { StoredAuditRecord } from "../domain/repositories/audit-log-repository.js";
import type { JsonObject, StoredDomainEvent } from "../domain/entities/domain-event.js";
import type { Account } from "../domain/entities/account.js";
import type { AccountSummary } from "../application/use-cases/get-account-summary.js";
import type { GroupLedgerEntry } from "../application/use-cases/get-group-ledger.js";
import type { CardCutoff } from "../application/use-cases/list-card-cutoffs.js";
import type { PostingDateChange } from "../application/use-cases/installment-purchases/change-installment-posting-date.js";
import type { InstallmentEditResult } from "../application/use-cases/installment-purchases/edit-installment-purchase.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import type { IssuedToken } from "../application/token-service.js";
import type { IssuedSession } from "../application/session-issuer.js";
import type { RefreshTransport } from "./schemas/auth-schemas.js";
import type { CrossBalanceDebt } from "../domain/entities/cross-balance.js";
import type { Budget } from "../domain/entities/budget.js";
import type { ExpenseCategory } from "../domain/entities/expense-category.js";
import type { ExpenseParticipation } from "../domain/entities/expense-participation.js";
import type { Notification } from "../domain/entities/notification.js";
import type { Investment } from "../domain/entities/investment.js";
import type { InvestmentContributionRecord } from "../domain/entities/investment-contribution-record.js";
import type { InvestmentReturnRecord } from "../domain/entities/investment-return-record.js";
import { NO_MARKS } from "../application/use-cases/personal-debts/movement-marks.js";
import type { MovementMarks } from "../application/use-cases/personal-debts/movement-marks.js";
import type { DebtCollection } from "../domain/entities/debt-collection.js";
import type { ContactReceivable } from "../application/use-cases/personal-debts/contact-receivable.js";
import type { PersonalDebtView } from "../application/use-cases/personal-debts/personal-debt-views.js";
import type { FeedbackView } from "../application/use-cases/feedback/feedback-view.js";
import type { Feedback } from "../domain/entities/feedback.js";
import type { Contact } from "../domain/entities/contact.js";
import type { ShoppingList, ShoppingListItem } from "../domain/entities/shopping-list.js";
import type { ShoppingListSummary } from "../domain/repositories/shopping-list-repository.js";
import type { Loan } from "../domain/entities/loan.js";
import type { LoanPayment } from "../domain/entities/loan-payment.js";
import type { Movement } from "../domain/entities/movement.js";
import type { SettlementPayment } from "../domain/entities/settlement-payment.js";
import type { SettlementTransition } from "../domain/entities/settlement-transition.js";
import type { SupportedCurrency } from "../domain/currency-catalog.js";
import type { SupportedLocale } from "../domain/locale-catalog.js";
import type { SupportedTimeZone } from "../domain/time-zone-catalog.js";
import type { User } from "../domain/entities/user.js";
import type { UserPreferences } from "../domain/entities/user-preferences.js";
import type { Page } from "../domain/repositories/pagination.js";
import type { UserPage } from "../domain/repositories/user-repository.js";
import type { CardPaymentResult } from "../application/use-cases/register-card-payment.js";
import type { PersonNet, SimplifiedPayment } from "../application/use-cases/simplify-debts.js";
import type { HouseholdSummaryResult } from "../application/use-cases/projections/get-household-summary.js";
import type { HouseholdDebt } from "../domain/entities/household-debt.js";
import type { HouseholdDebtCollection } from "../domain/entities/household-debt-collection.js";
import type { HouseholdDebtView } from "../application/use-cases/household-debts/household-debt-queries.js";
import type { ExpenseWithParticipations } from "../application/use-cases/expenses/create-expense-for-group.js";
import type { MonthlyReport } from "../application/use-cases/reports/get-monthly-report.js";
import type {
    AnalyticsReport,
    BalanceReport,
    BudgetReport,
    BudgetReportRow,
    DistributionReport,
    PersonalBalanceReport,
    PersonalDistributionReport,
} from "../application/use-cases/reports/report-types.js";

export interface AccountDto {
    id: string;
    userId: string;
    name: string;
    type: string;
    balanceInCents: number;
    creditLimitInCents: number | null;
    availableCreditInCents: number | null;
    cutOffDay: number | null;
    paymentDueDays: number | null;
    cutOffDayPurchaseCycle: string | null;
    installmentReservedInCents: number;
    createdAt: string;
}

export interface PendingInstallmentDto {
    purchaseId: string;
    description: string;
    totalInstallments: number;
    paidInstallments: number;
    advancedInstallments: number;
    remainingInstallments: number;
    monthlyPaymentInCents: number;
    partialPaidInCents: number;
    nextChargeAmountInCents: number;
    remainingDebtInCents: number;
    startDate: string;
    nextChargeDate: string | null;
}

export interface AccountSummaryDto {
    accountId: string;
    name: string;
    type: string;
    balanceInCents: number;
    balanceInFavorInCents: number;
    creditLimitInCents: number | null;
    availableCreditInCents: number | null;
    installmentDebtInCents: number;
    totalDebtInCents: number;
    cutOffDay: number | null;
    nextCutOffDate: string | null;
    daysUntilCutOff: number | null;
    paymentDueDays: number | null;
    nextPaymentDueDate: string | null;
    currentPaymentDueDate: string | null;
    daysUntilPaymentDue: number | null;
    nextInstallmentsTotalInCents: number;
    pendingInstallments: PendingInstallmentDto[];
    owedToMeInCents: number;
    ownShareInCents: number | null;
}

export interface CardCutoffDto {
    accountId: string;
    name: string;
    type: string;
    cutOffDay: number;
    nextCutOffDate: string;
    daysUntilCutOff: number;
    balanceInCents: number;
    creditLimitInCents: number | null;
    availableCreditInCents: number | null;
    installmentsDueAtCutOffInCents: number;
    paymentDueDays: number | null;
    nextPaymentDueDate: string | null;
    currentPaymentDueDate: string | null;
    daysUntilPaymentDue: number | null;
    statementCutOffDate: string | null;
    statementDueDate: string | null;
    daysUntilStatementDue: number | null;
    statementBalanceInCents: number | null;
    statementPaidInCents: number | null;
    payableInCents: number | null;
    unbilledInCents: number | null;
}

export interface MovementDto {
    id: string;
    accountId: string;
    destinationAccountId: string | null;
    type: string;
    amountInCents: number;
    category: string | null;
    description: string;
    date: string;
    createdAt: string;
    postedDate: string | null;
    recurringPaymentId: string | null;
    occurrenceDate: string | null;
    receivable: MovementMarks["receivable"];
    reimbursement: MovementMarks["reimbursement"];
    cashLoan: MovementMarks["cashLoan"];
}

export interface CardPaymentDto {
    id: string;
    sourceAccountId: string;
    amountInCents: number;
    description: string;
    date: string;
    createdAt: string;
}

export interface CardPaymentResultDto {
    payment: MovementDto;
    card: {
        accountId: string;
        balanceInCents: number;
        balanceInFavorInCents: number;
        availableCreditInCents: number | null;
        installmentReservedInCents: number;
    };
    sourceAccount: { accountId: string; balanceInCents: number };
}

export interface InstallmentPurchaseDto {
    id: string;
    accountId: string;
    description: string;
    category: string | null;
    totalAmountInCents: number;
    totalInstallments: number;
    paidInstallments: number;
    advancedInstallments: number;
    monthlyPaymentInCents: number;
    partialPaidInCents: number;
    nextChargeAmountInCents: number;
    remainingInstallments: number;
    remainingDebtInCents: number;
    active: boolean;
    status: string;
    nextChargeDate: string | null;
    startDate: string;
    createdAt: string;
    postedDate: string | null;
}

export interface PostingDateChangeDto extends Omit<PostingDateChange, "purchase"> {
    purchase: InstallmentPurchaseDto;
}

export interface InstallmentEditResultDto extends Omit<InstallmentEditResult, "purchase"> {
    purchase: InstallmentPurchaseDto;
}

export interface InstallmentPurchaseListItemDto extends InstallmentPurchaseDto {
    accountName: string;
}

export interface InstallmentPaymentResultDto {
    purchase: InstallmentPurchaseDto;
    movement: MovementDto;
}

export interface UserDto {
    id: string;
    email: string;
    name: string;
    role: string;
    createdAt: string;
    emailVerified: boolean;
}

export interface NewInvitationDto {
    id: string;
    code: string;
    role: InvitationRole;
    createdAt: string;
    expiresAt: string;
}

export interface InvitationDto {
    id: string;
    role: InvitationRole;
    createdAt: string;
    expiresAt: string;
    createdBy: { userId: string; name: string };
}

export interface InvitationPreviewDto {
    household: { name: string };
    invitedBy: { name: string };
    role: InvitationRole;
    expiresAt: string;
    alreadyMember: boolean;
}

export function serializeUser(user: User): UserDto {
    return {
        id: user.id,
        email: user.email.toString(),
        name: user.name,
        role: user.role,
        createdAt: user.createdAt.toISOString(),
        emailVerified: user.emailVerifiedAt !== null,
    };
}

export interface UserPageDto {
    data: UserDto[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
}

export function serializeUserPage(page: UserPage, query: { page: number; limit: number }): UserPageDto {
    return {
        data: page.items.map(serializeUser),
        page: query.page,
        limit: query.limit,
        total: page.total,
        totalPages: Math.ceil(page.total / query.limit),
    };
}

export function serializeAccount(account: Account): AccountDto {
    return {
        id: account.id,
        userId: account.userId,
        name: account.name,
        type: account.type,
        balanceInCents: account.currentBalance.amountInCents,
        creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
        availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
        cutOffDay: account.cutOffDay,
        paymentDueDays: account.paymentDueDays,
        cutOffDayPurchaseCycle: account.cutOffDayPurchaseCycle,
        installmentReservedInCents: account.installmentReserved.amountInCents,
        createdAt: account.createdAt.toISOString(),
    };
}

export function serializeCardPayment(movement: Movement): CardPaymentDto {
    return {
        id: movement.id,
        sourceAccountId: movement.accountId,
        amountInCents: movement.amount.amountInCents,
        description: movement.description,
        date: movement.date.toISOString(),
        createdAt: movement.createdAt.toISOString(),
    };
}

export function serializeCardPaymentResult(result: CardPaymentResult): CardPaymentResultDto {
    return {
        payment: serializeMovement(result.movement),
        card: {
            accountId: result.card.id,
            balanceInCents: result.card.currentBalance.amountInCents,
            balanceInFavorInCents: result.card.balanceInFavor.amountInCents,
            availableCreditInCents: result.card.availableCredit ? result.card.availableCredit.amountInCents : null,
            installmentReservedInCents: result.card.installmentReserved.amountInCents,
        },
        sourceAccount: { accountId: result.source.id, balanceInCents: result.source.currentBalance.amountInCents },
    };
}

export function serializeAccountSummary(summary: AccountSummary): AccountSummaryDto {
    return {
        accountId: summary.accountId,
        name: summary.name,
        type: summary.type,
        balanceInCents: summary.balanceInCents,
        balanceInFavorInCents: summary.balanceInFavorInCents,
        creditLimitInCents: summary.creditLimitInCents,
        availableCreditInCents: summary.availableCreditInCents,
        installmentDebtInCents: summary.installmentDebtInCents,
        totalDebtInCents: summary.totalDebtInCents,
        cutOffDay: summary.cutOffDay,
        nextCutOffDate: summary.nextCutOffDate,
        daysUntilCutOff: summary.daysUntilCutOff,
        paymentDueDays: summary.paymentDueDays,
        nextPaymentDueDate: summary.nextPaymentDueDate,
        currentPaymentDueDate: summary.currentPaymentDueDate,
        daysUntilPaymentDue: summary.daysUntilPaymentDue,
        nextInstallmentsTotalInCents: summary.nextInstallmentsTotalInCents,
        pendingInstallments: summary.pendingInstallments.map((row) => ({
            purchaseId: row.purchaseId,
            description: row.description,
            totalInstallments: row.totalInstallments,
            paidInstallments: row.paidInstallments,
            advancedInstallments: row.advancedInstallments,
            remainingInstallments: row.remainingInstallments,
            monthlyPaymentInCents: row.monthlyPaymentInCents,
            partialPaidInCents: row.partialPaidInCents,
            nextChargeAmountInCents: row.nextChargeAmountInCents,
            remainingDebtInCents: row.remainingDebtInCents,
            startDate: row.startDate.toISOString(),
            nextChargeDate: row.nextChargeDate,
        })),
        owedToMeInCents: summary.owedToMeInCents,
        ownShareInCents: summary.ownShareInCents,
    };
}

export function serializeCardCutoff(row: CardCutoff): CardCutoffDto {
    return {
        accountId: row.accountId,
        name: row.name,
        type: row.type,
        cutOffDay: row.cutOffDay,
        nextCutOffDate: row.nextCutOffDate,
        daysUntilCutOff: row.daysUntilCutOff,
        balanceInCents: row.balanceInCents,
        creditLimitInCents: row.creditLimitInCents,
        availableCreditInCents: row.availableCreditInCents,
        installmentsDueAtCutOffInCents: row.installmentsDueAtCutOffInCents,
        paymentDueDays: row.paymentDueDays,
        nextPaymentDueDate: row.nextPaymentDueDate,
        currentPaymentDueDate: row.currentPaymentDueDate,
        daysUntilPaymentDue: row.daysUntilPaymentDue,
        statementCutOffDate: row.statementCutOffDate,
        statementDueDate: row.statementDueDate,
        daysUntilStatementDue: row.daysUntilStatementDue,
        statementBalanceInCents: row.statementBalanceInCents,
        statementPaidInCents: row.statementPaidInCents,
        payableInCents: row.payableInCents,
        unbilledInCents: row.unbilledInCents,
    };
}

export function serializeMovement(movement: Movement, marks: MovementMarks = NO_MARKS): MovementDto {
    return {
        id: movement.id,
        accountId: movement.accountId,
        destinationAccountId: movement.destinationAccountId,
        type: movement.type,
        amountInCents: movement.amount.amountInCents,
        category: movement.category,
        description: movement.description,
        date: movement.date.toISOString(),
        createdAt: movement.createdAt.toISOString(),
        postedDate: movement.postedDate === null ? null : civilToIso(movement.postedDate),
        recurringPaymentId: movement.recurringPaymentId,
        occurrenceDate: movement.occurrenceDate === null ? null : civilToIso(movement.occurrenceDate),
        receivable: marks.receivable,
        reimbursement: marks.reimbursement,
        cashLoan: marks.cashLoan,
    };
}

export interface GlobalMovementDto extends MovementDto {
    accountName: string;
    destinationAccountName: string | null;
}

export interface CycleMovementDto extends GlobalMovementDto {
    posting: Posting;
}

export interface ProjectedItemDto {
    kind: ProjectedItem["kind"];
    sourceId: string;
    description: string;
    date: string;
    amountInCents: number;
    installmentNumber: number | null;
    totalInstallments: number | null;
    occurrenceStatus: ProjectedItem["occurrenceStatus"];
    owedToMeInCents: number;
    projected: true;
}

export interface StatementCycleViewDto extends PageDto<CycleMovementDto> {
    accountId: string;
    accountName: string;
    cycle: {
        cutOffDate: string;
        startDate: string;
        endDate: string;
        paymentDueDate: string | null;
        status: StatementCycleView["cycle"]["status"];
    };
    previous: { cutOffDate: string } | null;
    next: { cutOffDate: string } | null;
    totals: CycleTotals;
    projected: ProjectedItemDto[];
}

function accountNameOf(names: ReadonlyMap<string, string>, accountId: string): string {
    const name = names.get(accountId);
    // Una cuenta con movimientos no se puede borrar: faltar aquí es un defecto, no una entrada del usuario.
    if (name === undefined) throw new Error("movement references an account outside the requester scope");
    return name;
}

export function serializeGlobalMovement(
    movement: Movement,
    marks: MovementMarks | undefined,
    names: ReadonlyMap<string, string>,
): GlobalMovementDto {
    return {
        ...serializeMovement(movement, marks),
        accountName: accountNameOf(names, movement.accountId),
        destinationAccountName:
            movement.destinationAccountId === null ? null : accountNameOf(names, movement.destinationAccountId),
    };
}

export function serializeStatementCycleView(
    view: StatementCycleView,
    query: { page: number; limit: number },
    marks: ReadonlyMap<string, MovementMarks>,
): StatementCycleViewDto {
    const { cycle } = view;
    const page = serializePage({ items: view.items, total: view.total }, query, (entry: CycleMovement) => ({
        ...serializeGlobalMovement(entry.movement, marks.get(entry.movement.id), view.accountNames),
        posting: entry.posting,
    }));
    return {
        accountId: view.account.id,
        accountName: view.account.name,
        cycle: {
            cutOffDate: civilToIso(cycle.cutOffDate),
            startDate: civilToIso(cycle.start),
            endDate: civilToIso(cycle.end),
            paymentDueDate: cycle.paymentDueDate === null ? null : civilToIso(cycle.paymentDueDate),
            status: cycle.status,
        },
        previous: view.previous === null ? null : { cutOffDate: civilToIso(view.previous) },
        next: view.next === null ? null : { cutOffDate: civilToIso(view.next) },
        totals: view.totals,
        projected: view.projected.map((item) => ({
            kind: item.kind,
            sourceId: item.sourceId,
            description: item.description,
            date: civilToIso(item.date),
            amountInCents: item.amountInCents,
            installmentNumber: item.installmentNumber,
            totalInstallments: item.totalInstallments,
            occurrenceStatus: item.occurrenceStatus,
            owedToMeInCents: item.owedToMeInCents,
            projected: true,
        })),
        ...page,
    };
}

export function serializeInstallmentPurchase(purchase: InstallmentPurchase): InstallmentPurchaseDto {
    return {
        id: purchase.id,
        accountId: purchase.accountId,
        description: purchase.description,
        category: purchase.category,
        totalAmountInCents: purchase.totalAmount.amountInCents,
        totalInstallments: purchase.totalInstallments,
        paidInstallments: purchase.paidInstallments,
        advancedInstallments: purchase.advancedInstallments,
        monthlyPaymentInCents: purchase.monthlyPayment.amountInCents,
        partialPaidInCents: purchase.partialPaidInCents,
        nextChargeAmountInCents: purchase.nextChargeAmount.amountInCents,
        remainingInstallments: purchase.remainingInstallments,
        remainingDebtInCents: purchase.remainingDebt.amountInCents,
        active: purchase.isActive,
        status: purchase.status,
        nextChargeDate: purchase.nextChargeDate === null ? null : civilToIso(purchase.nextChargeDate),
        startDate: purchase.startDate.toISOString(),
        createdAt: purchase.createdAt.toISOString(),
        postedDate: purchase.postedDate === null ? null : civilToIso(purchase.postedDate),
    };
}

export function serializePostingDateChange(result: PostingDateChange): PostingDateChangeDto {
    return { ...result, purchase: serializeInstallmentPurchase(result.purchase) };
}

export function serializeInstallmentEdit(result: InstallmentEditResult): InstallmentEditResultDto {
    return { ...result, purchase: serializeInstallmentPurchase(result.purchase) };
}

export function serializeInstallmentPurchaseListItem(item: {
    purchase: InstallmentPurchase;
    accountName: string;
}): InstallmentPurchaseListItemDto {
    return { ...serializeInstallmentPurchase(item.purchase), accountName: item.accountName };
}

export function serializeIssuedToken(token: IssuedToken): {
    accessToken: string;
    tokenType: "Bearer";
    expiresIn: number;
} {
    return { accessToken: token.accessToken, tokenType: token.tokenType, expiresIn: token.expiresIn };
}

export function serializeAuthSession(
    user: User,
    session: IssuedSession,
    transport: RefreshTransport,
): ReturnType<typeof serializeIssuedToken> & {
    user: ReturnType<typeof serializeUser>;
    refreshExpiresIn: number;
    refreshToken?: string;
} {
    return {
        user: serializeUser(user),
        ...serializeIssuedToken(session.access),
        refreshExpiresIn: session.refreshExpiresIn,
        ...(transport === "body" ? { refreshToken: session.refreshToken } : {}),
    };
}

export interface PageDto<T> {
    data: T[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
}

export function serializePage<T, D>(
    page: Page<T>,
    query: { page: number; limit: number },
    serialize: (item: T) => D,
): PageDto<D> {
    return {
        data: page.items.map(serialize),
        page: query.page,
        limit: query.limit,
        total: page.total,
        totalPages: Math.ceil(page.total / query.limit),
    };
}

export interface MovementTotalsDto {
    incomeInCents: number;
    expenseInCents: number;
    transferInCents: number;
    netInCents: number;
    incomeCount: number;
    expenseCount: number;
    transferCount: number;
}

export function serializeMovementTotals(totals: MovementTotalsView): MovementTotalsDto {
    return {
        incomeInCents: totals.incomeInCents,
        expenseInCents: totals.expenseInCents,
        transferInCents: totals.transferInCents,
        netInCents: totals.netInCents,
        incomeCount: totals.incomeCount,
        expenseCount: totals.expenseCount,
        transferCount: totals.transferCount,
    };
}

export interface GroupDto {
    id: string;
    name: string;
    description: string | null;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
    myRole: string | null;
    memberCount: number;
}

export interface MemberDto {
    userId: string;
    name: string;
    email: string | null;
    deleted: boolean;
    role: string;
    joinedAt: string;
}

export interface CategoryDto {
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
}

export interface ParticipationDto {
    id: string;
    expenseId: string;
    userId: string;
    amountInCents: number;
    createdAt: string;
}

export interface ExpenseDto {
    id: string;
    folio: string;
    groupId: string;
    paidBy: string;
    categoryId: string;
    categoryName: string;
    shoppingListId: string | null;
    description: string;
    notes: string | null;
    amountInCents: number;
    date: string;
    createdAt: string;
    updatedAt: string;
    participations: ParticipationDto[];
    debts: ExpenseDebtDto[];
}

export interface ExpenseDebtDto {
    id: string;
    debtorUserId: string;
    amountInCents: number;
    status: string;
}

export interface SettlementDto {
    id: string;
    groupId: string;
    fromUserId: string;
    toUserId: string;
    amountInCents: number;
    status: string;
    notes: string | null;
    paidAt: string | null;
    verifiedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface LoanDto {
    id: string;
    groupId: string;
    lenderId: string;
    borrowerId: string;
    amountInCents: number;
    remainingInCents: number;
    description: string;
    status: string;
    date: string;
    createdBy: string;
    settledAt: string | null;
    settledBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface LoanPaymentDto {
    id: string;
    loanId: string;
    groupId: string;
    amountInCents: number;
    paidBy: string;
    remainingAfterInCents: number;
    createdAt: string;
}

export interface LoanPaymentResultDto extends LoanPaymentDto {
    remainingInCents: number;
    loanStatus: string;
}

export interface InvestmentDto {
    id: string;
    groupId: string;
    name: string;
    expectedReturn: number | null;
    status: string;
    investedInCents: number;
    totalReturnInCents: number;
    date: string;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
}

export interface ShoppingListDto {
    id: string;
    groupId: string;
    name: string;
    status: string;
    createdBy: string;
    itemCount: number;
    purchasedCount: number;
    spentInCents: number;
    createdAt: string;
    updatedAt: string;
}

export interface ShoppingListItemDto {
    id: string;
    listId: string;
    groupId: string;
    name: string;
    quantity: number;
    estimatedPriceInCents: number | null;
    status: "PENDING" | "PURCHASED";
    addedBy: string;
    purchasedBy: string | null;
    purchasedPriceInCents: number | null;
    purchasedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface InvestmentContributionDto {
    id: string;
    investmentId: string;
    groupId: string;
    userId: string;
    amountInCents: number;
    createdAt: string;
}

export interface InvestmentContributionResultDto extends InvestmentContributionDto {
    investedInCents: number;
}

export interface InvestmentReturnDto {
    id: string;
    investmentId: string;
    groupId: string;
    amountInCents: number;
    description: string | null;
    registeredBy: string;
    createdAt: string;
}

export interface InvestmentReturnResultDto extends InvestmentReturnDto {
    totalReturnInCents: number;
}

export interface SettlementTransitionDto {
    id: string;
    settlementId: string;
    fromStatus: string | null;
    toStatus: string;
    actorUserId: string;
    notes: string | null;
    createdAt: string;
}

export interface BudgetDto {
    id: string;
    groupId: string;
    categoryId: string;
    limitAmountInCents: number;
    periodStart: string;
    periodEnd: string;
    createdBy: string;
    createdAt: string;
}

export function serializeBudget(budget: Budget): BudgetDto {
    return {
        id: budget.id,
        groupId: budget.groupId,
        categoryId: budget.categoryId,
        limitAmountInCents: budget.limitAmount.amountInCents,
        periodStart: budget.periodStart.toISOString(),
        periodEnd: budget.periodEnd.toISOString(),
        createdBy: budget.createdBy,
        createdAt: budget.createdAt.toISOString(),
    };
}

export interface GroupBalanceEntryDto {
    debtorId: string;
    creditorId: string;
    amountInCents: number;
}

export function serializeBalance(debt: CrossBalanceDebt): GroupBalanceEntryDto {
    return { debtorId: debt.debtorId, creditorId: debt.creditorId, amountInCents: debt.amount.amountInCents };
}

export interface GroupLedgerEntryDto {
    type: "expense" | "loan";
    id: string;
    description: string;
    amountInCents: number;
    date: string;
    involvedUserIds: string[];
    implicitPayerShareInCents: number;
}

export function serializeLedgerEntry(entry: GroupLedgerEntry): GroupLedgerEntryDto {
    return {
        type: entry.type,
        id: entry.id,
        description: entry.description,
        amountInCents: entry.amountInCents,
        date: entry.date.toISOString(),
        involvedUserIds: entry.involvedUserIds,
        implicitPayerShareInCents: entry.implicitPayerShareInCents,
    };
}

export interface NetBalanceDto {
    userId: string;
    netInCents: number;
}

export interface SimplifiedPaymentDto {
    debtorId: string;
    creditorId: string;
    amountInCents: number;
}

export function serializeNetBalance(net: PersonNet): NetBalanceDto {
    return { userId: net.userId, netInCents: net.net };
}

export function serializeSimplifiedPayment(payment: SimplifiedPayment): SimplifiedPaymentDto {
    return { debtorId: payment.debtorId, creditorId: payment.creditorId, amountInCents: payment.amountInCents };
}

export function serializeGroup({ group, myRole, memberCount }: GroupView): GroupDto {
    return {
        id: group.id,
        name: group.name,
        description: group.description,
        createdBy: group.createdBy,
        createdAt: group.createdAt.toISOString(),
        updatedAt: group.updatedAt.toISOString(),
        myRole,
        memberCount,
    };
}

export function serializeMember({ membership, user }: MemberView): MemberDto {
    return {
        userId: membership.userId,
        name: user.name,
        email: user.isDeleted() ? null : user.email.toString(),
        deleted: user.isDeleted(),
        role: membership.role,
        joinedAt: membership.joinedAt.toISOString(),
    };
}

export function serializeNewInvitation(invitation: HouseholdInvitation, code: string): NewInvitationDto {
    return {
        id: invitation.id,
        code,
        role: invitation.role,
        createdAt: invitation.createdAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
    };
}

export function serializeInvitation({ invitation, creatorName }: InvitationView): InvitationDto {
    return {
        id: invitation.id,
        role: invitation.role,
        createdAt: invitation.createdAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
        createdBy: { userId: invitation.createdBy, name: creatorName },
    };
}

export function serializeInvitationPreview(preview: InvitationPreview): InvitationPreviewDto {
    return {
        household: { name: preview.householdName },
        invitedBy: { name: preview.inviterName },
        role: preview.role,
        expiresAt: preview.expiresAt.toISOString(),
        alreadyMember: preview.alreadyMember,
    };
}

export function serializeCategory(category: ExpenseCategory): CategoryDto {
    return {
        id: category.id,
        name: category.name,
        createdAt: category.createdAt.toISOString(),
        updatedAt: category.updatedAt.toISOString(),
    };
}

export function serializeParticipation(participation: ExpenseParticipation): ParticipationDto {
    return {
        id: participation.id,
        expenseId: participation.expenseId,
        userId: participation.userId,
        amountInCents: participation.amount.amountInCents,
        createdAt: participation.createdAt.toISOString(),
    };
}

export function serializeExpense(
    { expense, participations }: ExpenseWithParticipations,
    categoryNames: ReadonlyMap<string, string>,
    debts: readonly HouseholdDebt[] = [],
): ExpenseDto {
    return {
        id: expense.id,
        folio: formatFolio(expense.folio),
        groupId: expense.groupId,
        paidBy: expense.paidBy,
        categoryId: expense.categoryId,
        categoryName: categoryNames.get(expense.categoryId) ?? "Unknown",
        shoppingListId: expense.shoppingListId,
        description: expense.description,
        notes: expense.notes,
        amountInCents: expense.amount.amountInCents,
        date: expense.date.toISOString(),
        createdAt: expense.createdAt.toISOString(),
        updatedAt: expense.updatedAt.toISOString(),
        participations: participations.map(serializeParticipation),
        debts: debts.map((debt) => ({
            id: debt.id,
            debtorUserId: debt.debtorUserId,
            amountInCents: debt.amountInCents,
            status: debt.status,
        })),
    };
}

export function serializeSettlement(settlement: SettlementPayment): SettlementDto {
    return {
        id: settlement.id,
        groupId: settlement.groupId,
        fromUserId: settlement.fromUserId,
        toUserId: settlement.toUserId,
        amountInCents: settlement.amount.amountInCents,
        status: settlement.status,
        notes: settlement.notes,
        paidAt: settlement.paidAt?.toISOString() ?? null,
        verifiedAt: settlement.verifiedAt?.toISOString() ?? null,
        createdAt: settlement.createdAt.toISOString(),
        updatedAt: settlement.updatedAt.toISOString(),
    };
}

export function serializeLoan(loan: Loan): LoanDto {
    return {
        id: loan.id,
        groupId: loan.groupId,
        lenderId: loan.lenderId,
        borrowerId: loan.borrowerId,
        amountInCents: loan.loanedAmount.amountInCents,
        remainingInCents: loan.remainingBalance.amountInCents,
        description: loan.description,
        status: loan.currentStatus,
        date: loan.date.toISOString(),
        createdBy: loan.createdBy,
        settledAt: loan.settledAt?.toISOString() ?? null,
        settledBy: loan.settledBy,
        createdAt: loan.createdAt.toISOString(),
        updatedAt: loan.updatedAt.toISOString(),
    };
}

export function serializeLoanPayment(payment: LoanPayment): LoanPaymentDto {
    return {
        id: payment.id,
        loanId: payment.loanId,
        groupId: payment.groupId,
        amountInCents: payment.amount.amountInCents,
        paidBy: payment.paidBy,
        remainingAfterInCents: payment.remainingAfter.amountInCents,
        createdAt: payment.createdAt.toISOString(),
    };
}

export function serializeLoanPaymentResult(payment: LoanPayment, loan: Loan): LoanPaymentResultDto {
    return {
        ...serializeLoanPayment(payment),
        remainingInCents: loan.remainingBalance.amountInCents,
        loanStatus: loan.currentStatus,
    };
}

export function serializeInvestment(investment: Investment): InvestmentDto {
    return {
        id: investment.id,
        groupId: investment.groupId,
        name: investment.name,
        expectedReturn: investment.expectedReturn,
        status: investment.currentStatus,
        investedInCents: investment.investedAmount.amountInCents,
        totalReturnInCents: investment.totalReturn,
        date: investment.date.toISOString(),
        createdBy: investment.createdBy,
        createdAt: investment.createdAt.toISOString(),
        updatedAt: investment.updatedAt.toISOString(),
    };
}

export function serializeInvestmentContribution(contribution: InvestmentContributionRecord): InvestmentContributionDto {
    return {
        id: contribution.id,
        investmentId: contribution.investmentId,
        groupId: contribution.groupId,
        userId: contribution.userId,
        amountInCents: contribution.amount.amountInCents,
        createdAt: contribution.createdAt.toISOString(),
    };
}

export function serializeInvestmentContributionResult(
    contribution: InvestmentContributionRecord,
    investment: Investment,
): InvestmentContributionResultDto {
    return {
        ...serializeInvestmentContribution(contribution),
        investedInCents: investment.investedAmount.amountInCents,
    };
}

export function serializeInvestmentReturn(record: InvestmentReturnRecord): InvestmentReturnDto {
    return {
        id: record.id,
        investmentId: record.investmentId,
        groupId: record.groupId,
        amountInCents: record.amountInCents,
        description: record.description,
        registeredBy: record.registeredBy,
        createdAt: record.createdAt.toISOString(),
    };
}

export function serializeInvestmentReturnResult(
    record: InvestmentReturnRecord,
    investment: Investment,
): InvestmentReturnResultDto {
    return { ...serializeInvestmentReturn(record), totalReturnInCents: investment.totalReturn };
}

export function serializeSettlementTransition(entry: SettlementTransition): SettlementTransitionDto {
    return {
        id: entry.id,
        settlementId: entry.settlementId,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        actorUserId: entry.actorUserId,
        notes: entry.notes,
        createdAt: entry.createdAt.toISOString(),
    };
}

export interface NotificationDto {
    id: string;
    type: string;
    message: string;
    settlementId: string | null;
    groupId: string | null;
    actorUserId: string | null;
    accountId: string | null;
    cutOffDate: string | null;
    dueDate: string | null;
    recurringPaymentId: string | null;
    personalDebtId: string | null;
    householdDebtId: string | null;
    amountInCents: number | null;
    read: boolean;
    readAt: string | null;
    createdAt: string;
}

// Sin userId del destinatario ni historyEntryId: la bandeja es personal y el historial es un detalle interno.
export function serializeNotification(notification: Notification): NotificationDto {
    return {
        id: notification.id,
        type: notification.type,
        message: notification.message,
        settlementId: notification.settlementId,
        groupId: notification.groupId,
        actorUserId: notification.actorUserId,
        accountId: notification.accountId,
        cutOffDate: notification.cutOffDate,
        dueDate: notification.dueDate,
        recurringPaymentId: notification.recurringPaymentId,
        personalDebtId: notification.personalDebtId,
        householdDebtId: notification.householdDebtId,
        amountInCents: notification.amountInCents,
        read: notification.isRead(),
        readAt: notification.readAt ? notification.readAt.toISOString() : null,
        createdAt: notification.createdAt.toISOString(),
    };
}

export interface DomainEventDto {
    id: string;
    sequence: number;
    type: string;
    aggregate: string;
    aggregateId: string;
    groupId: string | null;
    actorId: string;
    occurredAt: string;
    payload: JsonObject;
}

// Sin ipAddress, before ni after: son para la bitácora de auditoría exclusiva del administrador.
export function serializeDomainEvent({ sequence, event }: StoredDomainEvent): DomainEventDto {
    return {
        id: event.id,
        sequence,
        type: event.type,
        aggregate: event.aggregate,
        aggregateId: event.aggregateId,
        groupId: event.groupId,
        actorId: event.actorId,
        occurredAt: event.occurredAt.toISOString(),
        payload: event.payload,
    };
}

export interface AuditLogDto {
    id: string;
    sequence: number;
    eventId: string | null;
    action: string;
    entity: string;
    entityId: string | null;
    groupId: string | null;
    actorId: string | null;
    ipAddress: string | null;
    occurredAt: string;
    before: JsonObject | null;
    after: JsonObject | null;
    outcome: string;
    reason: string | null;
    resource: string | null;
    subject: string | null;
}

// Único DTO que expone IP, estados, motivo y huella del sujeto; solo lo sirve el endpoint del administrador.
export function serializeAuditLog(record: StoredAuditRecord): AuditLogDto {
    const { sequence, entry } = record;
    const common = {
        id: entry.id,
        sequence,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId,
        actorId: entry.actorId,
        ipAddress: entry.ipAddress,
        occurredAt: entry.occurredAt.toISOString(),
    };
    if (record.kind === "security") {
        const { entry: security } = record;
        return {
            ...common,
            eventId: null,
            groupId: null,
            before: null,
            after: null,
            outcome: security.outcome,
            reason: security.reason,
            resource: security.resource,
            subject: security.subject,
        };
    }
    return {
        ...common,
        eventId: record.entry.eventId,
        groupId: record.entry.groupId,
        before: record.entry.before,
        after: record.entry.after,
        outcome: "success",
        reason: null,
        resource: null,
        subject: null,
    };
}

export interface HouseholdSummaryDto {
    groupId: string;
    expenses: {
        count: number;
        totalInCents: number;
        byCategory: { categoryId: string; categoryName: string; count: number; totalInCents: number }[];
        byPayer: { userId: string; count: number; totalInCents: number }[];
    };
    settlements: {
        pendingCount: number;
        pendingInCents: number;
        byStatus: { status: string; count: number; totalInCents: number }[];
    };
    consistency: { mode: "eventual"; stale: boolean };
}

// Solo agregados y ids: la proyección no guarda descripciones ni notas, y el DTO no expone secuencias del log.
export function serializeHouseholdSummary(
    { groupId, summary, stale }: HouseholdSummaryResult,
    categoryNames: ReadonlyMap<string, string>,
): HouseholdSummaryDto {
    return {
        groupId,
        expenses: {
            count: summary.expenses.count,
            totalInCents: summary.expenses.totalInCents,
            byCategory: summary.expenses.byCategory.map((bucket) => ({
                ...bucket,
                categoryName: categoryNames.get(bucket.categoryId) ?? "Unknown",
            })),
            byPayer: summary.expenses.byPayer.map((bucket) => ({ ...bucket })),
        },
        settlements: {
            pendingCount: summary.settlements.pendingCount,
            pendingInCents: summary.settlements.pendingInCents,
            byStatus: summary.settlements.byStatus.map((bucket) => ({ ...bucket })),
        },
        consistency: { mode: "eventual", stale },
    };
}

export interface BalanceReportDto {
    groupId: string;
    asOf: string;
    period: { from: string; to: string; expenseCount: number; expensesInCents: number };
    household: BalanceReport["household"];
    personal: BalanceReport["personal"];
}

export function serializeBalanceReport(report: BalanceReport): BalanceReportDto {
    return {
        groupId: report.groupId,
        asOf: report.asOf.toISOString(),
        period: {
            from: report.period.from.toISOString(),
            to: report.period.to.toISOString(),
            expenseCount: report.period.expenseCount,
            expensesInCents: report.period.expensesInCents,
        },
        household: report.household,
        personal: report.personal,
    };
}

export interface DistributionReportDto {
    groupId: string;
    period: { from: string; to: string };
    household: DistributionReport["household"];
    personal: DistributionReport["personal"];
}

export function serializeDistributionReport(report: DistributionReport): DistributionReportDto {
    return {
        groupId: report.groupId,
        period: { from: report.period.from.toISOString(), to: report.period.to.toISOString() },
        household: report.household,
        personal: report.personal,
    };
}

export interface PersonalBalanceDto {
    asOf: string;
    personal: PersonalBalanceReport["personal"];
}

export function serializePersonalBalance(report: PersonalBalanceReport): PersonalBalanceDto {
    return { asOf: report.asOf.toISOString(), personal: report.personal };
}

export interface PersonalDistributionDto {
    period: { from: string; to: string };
    personal: PersonalDistributionReport["personal"];
}

export function serializePersonalDistribution(report: PersonalDistributionReport): PersonalDistributionDto {
    return {
        period: { from: report.period.from.toISOString(), to: report.period.to.toISOString() },
        personal: report.personal,
    };
}

export interface BudgetReportDto {
    groupId: string;
    period: { from: string; to: string };
    rows: (Omit<BudgetReportRow, "periodStart" | "periodEnd"> & { periodStart: string; periodEnd: string })[];
    unbudgeted: BudgetReport["unbudgeted"];
    totals: BudgetReport["totals"];
}

export function serializeBudgetReport(report: BudgetReport): BudgetReportDto {
    return {
        groupId: report.groupId,
        period: { from: report.period.from.toISOString(), to: report.period.to.toISOString() },
        rows: report.rows.map((row) => ({
            ...row,
            periodStart: row.periodStart.toISOString(),
            periodEnd: row.periodEnd.toISOString(),
        })),
        unbudgeted: report.unbudgeted,
        totals: report.totals,
    };
}

export interface AnalyticsReportDto extends Omit<AnalyticsReport, "asOf" | "period" | "series"> {
    asOf: string;
    period: { from: string; to: string };
    series: (Omit<AnalyticsReport["series"][number], "from" | "to"> & { from: string; to: string })[];
}

export function serializeAnalyticsReport(report: AnalyticsReport): AnalyticsReportDto {
    return {
        groupId: report.groupId,
        asOf: report.asOf.toISOString(),
        period: { from: report.period.from.toISOString(), to: report.period.to.toISOString() },
        series: report.series.map((row) => ({ ...row, from: row.from.toISOString(), to: row.to.toISOString() })),
        summary: report.summary,
        trend: report.trend,
        members: report.members,
        debts: report.debts,
    };
}

export interface ContactDto {
    id: string;
    name: string;
    email: string | null;
    archived: boolean;
    archivedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export function serializeContact(contact: Contact): ContactDto {
    return {
        id: contact.id,
        name: contact.name,
        email: contact.email === null ? null : contact.email.toString(),
        archived: contact.isArchived,
        archivedAt: contact.archivedAt === null ? null : contact.archivedAt.toISOString(),
        createdAt: contact.createdAt.toISOString(),
        updatedAt: contact.updatedAt.toISOString(),
    };
}

export function serializeShoppingList(list: ShoppingList, summary: ShoppingListSummary): ShoppingListDto {
    return {
        id: list.id,
        groupId: list.groupId,
        name: list.name,
        status: list.currentStatus,
        createdBy: list.createdBy,
        itemCount: summary.itemCount,
        purchasedCount: summary.purchasedCount,
        spentInCents: summary.spentInCents,
        createdAt: list.createdAt.toISOString(),
        updatedAt: list.updatedAt.toISOString(),
    };
}

export function serializeShoppingListItem(item: ShoppingListItem): ShoppingListItemDto {
    return {
        id: item.id,
        listId: item.listId,
        groupId: item.groupId,
        name: item.name,
        quantity: item.quantity,
        estimatedPriceInCents: item.estimatedPriceInCents,
        status: item.isPurchased ? "PURCHASED" : "PENDING",
        addedBy: item.addedBy,
        purchasedBy: item.purchasedByUserId,
        purchasedPriceInCents: item.purchasedPriceInCents,
        purchasedAt: item.purchasedAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
    };
}

export interface MonthlyReportDto extends Omit<MonthlyReport, "from" | "to"> {
    from: string;
    to: string;
}

export function serializeMonthlyReport(report: MonthlyReport): MonthlyReportDto {
    return { ...report, from: report.from.toISOString(), to: report.to.toISOString() };
}

export interface PersonalDebtDto {
    id: string;
    status: string;
    concept: string;
    amountInCents: number;
    collectedInCents: number;
    remainingInCents: number;
    dueNowInCents: number;
    date: string;
    dueDate: string | null;
    contact: { id: string; name: string };
    account: { id: string; name: string };
    source: { type: string; movementId?: string; installmentPurchaseId?: string };
    installments?: { number: number; amountInCents: number; collectedInCents: number; due: boolean }[];
    cancelReason?: string;
    collectedBeforeCancelInCents?: number;
    createdAt: string;
    updatedAt: string;
}

export interface DebtCollectionDto {
    id: string;
    debtId: string;
    amountInCents: number;
    accountId: string;
    movementId: string | null;
    note: string | null;
    createdAt: string;
}

export function serializePersonalDebt(view: PersonalDebtView): PersonalDebtDto {
    const { debt } = view;
    const dto: PersonalDebtDto = {
        id: debt.id,
        status: debt.status,
        concept: debt.concept,
        amountInCents: debt.amountInCents,
        collectedInCents: debt.collectedInCents,
        remainingInCents: debt.remainingInCents,
        dueNowInCents: debt.dueNowInCents,
        date: debt.date.toISOString(),
        dueDate: debt.dueDate === null ? null : civilToIso(debt.dueDate),
        contact: { id: debt.contactId, name: view.contactName },
        account: { id: debt.creditorAccountId, name: view.accountName },
        source: debt.isInstallment
            ? { type: debt.origin, installmentPurchaseId: debt.purchaseId ?? "" }
            : { type: debt.origin, movementId: debt.movementId ?? "" },
        createdAt: debt.createdAt.toISOString(),
        updatedAt: debt.updatedAt.toISOString(),
    };
    if (debt.isInstallment) dto.installments = debt.installmentPlan();
    if (debt.cancelReason !== null) dto.cancelReason = debt.cancelReason;
    if (debt.collectedBeforeCancelInCents !== null) {
        dto.collectedBeforeCancelInCents = debt.collectedBeforeCancelInCents;
    }
    return dto;
}

export function serializeDebtCollection(view: {
    collection: DebtCollection;
    movementId: string | null;
}): DebtCollectionDto {
    const { collection } = view;
    return {
        id: collection.id,
        debtId: collection.debtId,
        amountInCents: collection.amountInCents,
        accountId: collection.accountId,
        movementId: view.movementId,
        note: collection.note,
        createdAt: collection.createdAt.toISOString(),
    };
}

export function serializeContactReceivable(receivable: ContactReceivable) {
    return {
        ...receivable,
        debts: receivable.debts.map((debt) => ({
            debtId: debt.debtId,
            accountId: debt.accountId,
            concept: debt.concept,
            date: debt.date.toISOString(),
            dueDate: debt.dueDate === null ? null : civilToIso(debt.dueDate),
            overdue: debt.overdue,
            remainingInCents: debt.remainingInCents,
            dueNowInCents: debt.dueNowInCents,
        })),
    };
}

export interface HouseholdDebtDto {
    id: string;
    groupId: string;
    role: string;
    status: string;
    concept: string;
    notes: string | null;
    amountInCents: number;
    collectedInCents: number;
    remainingInCents: number;
    creditorUserId: string;
    debtorUserId: string;
    expenseId: string;
    dueDate: string | null;
    dispute: { reason: string; openedAt: string; resolution: string } | null;
    createdAt: string;
    updatedAt: string;
    settledAt: string | null;
    cancelledAt: string | null;
}

export function serializeHouseholdDebt({ debt, role }: HouseholdDebtView): HouseholdDebtDto {
    const disputed =
        debt.disputeReason !== null && debt.disputedAt !== null && debt.disputeResolution !== null
            ? {
                  reason: debt.disputeReason,
                  openedAt: debt.disputedAt.toISOString(),
                  resolution: debt.disputeResolution,
              }
            : null;
    return {
        id: debt.id,
        groupId: debt.groupId,
        role,
        status: debt.status,
        concept: debt.concept,
        notes: debt.notes,
        amountInCents: debt.amountInCents,
        collectedInCents: debt.collectedInCents,
        remainingInCents: debt.remainingInCents,
        creditorUserId: debt.creditorUserId,
        debtorUserId: debt.debtorUserId,
        expenseId: debt.expenseId,
        dueDate: debt.dueDate === null ? null : civilToIso(debt.dueDate),
        dispute: disputed,
        createdAt: debt.createdAt.toISOString(),
        updatedAt: debt.updatedAt.toISOString(),
        settledAt: debt.settledAt?.toISOString() ?? null,
        cancelledAt: debt.cancelledAt?.toISOString() ?? null,
    };
}

export interface HouseholdDebtCollectionDto {
    id: string;
    debtId: string;
    amountInCents: number;
    remainingAfterInCents: number;
    collectedBy: string;
    createdAt: string;
}

export function serializeHouseholdDebtCollection(collection: HouseholdDebtCollection): HouseholdDebtCollectionDto {
    return {
        id: collection.id,
        debtId: collection.debtId,
        amountInCents: collection.amountInCents,
        remainingAfterInCents: collection.remainingAfterInCents,
        collectedBy: collection.collectedBy,
        createdAt: collection.createdAt.toISOString(),
    };
}

export interface MyShareLineDto {
    type: MyShareLine["type"];
    origin: MyShareLine["origin"];
    refId: string;
    counterpartyUserId: string;
    direction: MyShareLine["direction"];
    amountInCents: number;
    description: string;
    date: string;
    status: string | null;
    categoryId: string | null;
    shoppingListId: string | null;
    shoppingListName: string | null;
}

export interface MyShareSummaryDto {
    groupId: string;
    userId: string;
    netInCents: number;
    iOweInCents: number;
    owedToMeInCents: number;
    counterparties: { userId: string; netInCents: number }[];
    byOrigin: {
        origin: MyShareLine["origin"];
        owedToMeInCents: number;
        iOweInCents: number;
        netInCents: number;
        lineCount: number;
    }[];
    pendingPayments: { debtorId: string; creditorId: string; amountInCents: number; role: "debtor" | "creditor" }[];
    reconciled: boolean;
    generatedAt: string;
}

export function serializeMyShareLine(line: MyShareLine): MyShareLineDto {
    return {
        type: line.type,
        origin: line.origin,
        refId: line.refId,
        counterpartyUserId: line.counterpartyUserId,
        direction: line.direction,
        amountInCents: line.amountInCents,
        description: line.description,
        date: line.date.toISOString(),
        status: line.status,
        categoryId: line.categoryId,
        shoppingListId: line.shoppingListId,
        shoppingListName: line.shoppingListName,
    };
}

export function serializeMyShareSummary(summary: MyShareSummary): MyShareSummaryDto {
    return {
        groupId: summary.groupId,
        userId: summary.userId,
        netInCents: summary.netInCents,
        iOweInCents: summary.iOweInCents,
        owedToMeInCents: summary.owedToMeInCents,
        counterparties: summary.counterparties.map(({ userId, netInCents }) => ({ userId, netInCents })),
        byOrigin: summary.byOrigin.map((entry) => ({
            origin: entry.origin,
            owedToMeInCents: entry.owedToMeInCents,
            iOweInCents: entry.iOweInCents,
            netInCents: entry.netInCents,
            lineCount: entry.lineCount,
        })),
        pendingPayments: summary.pendingPayments.map((payment) => ({
            debtorId: payment.debtorId,
            creditorId: payment.creditorId,
            amountInCents: payment.amountInCents,
            role: payment.role,
        })),
        reconciled: summary.reconciled,
        generatedAt: summary.generatedAt.toISOString(),
    };
}

export interface RecurringPaymentDto {
    id: string;
    name: string;
    amountInCents: number;
    frequency: string;
    payDay: number;
    payMonth: number | null;
    startDate: string;
    accountId: string;
    category: string | null;
    processingDays: number;
    nextDueDate: string;
    createdAt: string;
    updatedAt: string;
}

export function serializeRecurringPayment(view: RecurringPaymentView): RecurringPaymentDto {
    const { payment } = view;
    return {
        id: payment.id,
        name: payment.name,
        amountInCents: payment.amount.amountInCents,
        frequency: payment.frequency,
        payDay: payment.payDay,
        payMonth: payment.payMonth,
        startDate: civilToIso(payment.startDate),
        accountId: payment.accountId,
        category: payment.category,
        processingDays: payment.processingDays,
        nextDueDate: civilToIso(view.nextDueDate),
        createdAt: payment.createdAt.toISOString(),
        updatedAt: payment.updatedAt.toISOString(),
    };
}

export interface RecurringOccurrenceDto {
    paymentId: string;
    name: string;
    date: string;
    amountInCents: number;
    accountId: string;
    category: string | null;
    status: string;
    movementId: string | null;
    posting: Posting | null;
}

export function serializeOccurrence(occurrence: RecurringOccurrence): RecurringOccurrenceDto {
    return {
        paymentId: occurrence.paymentId,
        name: occurrence.name,
        date: civilToIso(occurrence.date),
        amountInCents: occurrence.amountInCents,
        accountId: occurrence.accountId,
        category: occurrence.category,
        status: occurrence.status,
        movementId: occurrence.movementId,
        posting: occurrence.posting,
    };
}

export interface RecurringConfirmationDto {
    movement: MovementDto;
    posting: Posting;
    account: { accountId: string; balanceInCents: number; availableCreditInCents: number | null };
}

export function serializeRecurringConfirmation(confirmation: RecurringPaymentConfirmation): RecurringConfirmationDto {
    const { account } = confirmation;
    return {
        movement: serializeMovement(confirmation.movement),
        posting: confirmation.posting,
        account: {
            accountId: account.id,
            balanceInCents: account.currentBalance.amountInCents,
            availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
        },
    };
}

export interface UserPreferencesDto {
    userId: string;
    currency: string;
    theme: string;
    locale: string;
    timeZone: string;
    palette: string;
    reminderLeadDays: number;
    cardCutOffReminders: boolean;
    cardPaymentReminders: boolean;
    installmentChargeReminders: boolean;
    recurringPaymentReminders: boolean;
    debtReminders: boolean;
    updatedAt: string | null;
}

export function serializeUserPreferences(preferences: UserPreferences): UserPreferencesDto {
    return {
        userId: preferences.userId,
        ...preferences.effective(),
        updatedAt: preferences.updatedAt === null ? null : preferences.updatedAt.toISOString(),
    };
}

export interface CurrencyDto {
    code: string;
    name: string;
    minorUnits: number;
}

export function serializeCurrency(currency: SupportedCurrency): CurrencyDto {
    return { code: currency.code, name: currency.name, minorUnits: currency.minorUnits };
}

export interface LocaleDto {
    code: string;
    name: string;
}

export function serializeLocale(locale: SupportedLocale): LocaleDto {
    return { code: locale.code, name: locale.name };
}

export interface TimeZoneDto {
    code: string;
    name: string;
}

export function serializeTimeZone(zone: SupportedTimeZone): TimeZoneDto {
    return { code: zone.code, name: zone.name };
}

export type DashboardSummaryDto = Omit<DashboardSummary, "generatedAt" | "recentMovements" | "monthMovements"> & {
    generatedAt: string;
    recentMovements: GlobalMovementDto[];
    monthMovements: MovementTotalsDto;
};

export function serializeDashboardSummary(
    summary: DashboardSummary,
    marks: ReadonlyMap<string, MovementMarks>,
): DashboardSummaryDto {
    const { recentMovements, monthMovements, generatedAt, ...rest } = summary;
    return {
        generatedAt: generatedAt.toISOString(),
        ...rest,
        recentMovements: recentMovements.page.items.map((movement) =>
            serializeGlobalMovement(movement, marks.get(movement.id), recentMovements.accountNames),
        ),
        monthMovements: serializeMovementTotals(monthMovements),
    };
}

export function serializeFeedbackReceipt(feedback: Feedback) {
    return {
        id: feedback.id,
        type: feedback.type,
        status: feedback.status,
        createdAt: feedback.createdAt.toISOString(),
    };
}

export function serializeFeedback({ feedback, author }: FeedbackView) {
    return {
        id: feedback.id,
        type: feedback.type,
        message: feedback.message,
        page: feedback.page,
        appVersion: feedback.appVersion,
        userAgent: feedback.userAgent,
        screenWidth: feedback.screenWidth,
        screenHeight: feedback.screenHeight,
        status: feedback.status,
        createdAt: feedback.createdAt.toISOString(),
        statusChangedAt: feedback.statusChangedAt === null ? null : feedback.statusChangedAt.toISOString(),
        author,
    };
}

export function serializeSupportRequest({ request, user, requestedBy }: SupportRequestView) {
    const iso = (at: Date | null) => at?.toISOString() ?? null;
    return {
        id: request.id,
        kind: request.kind,
        status: request.status,
        reason: request.reason,
        user,
        requestedBy,
        newEmail: request.newEmail,
        createdAt: request.createdAt.toISOString(),
        expiresAt: iso(request.expiresAt),
        confirmedAt: iso(request.confirmedAt),
        appliesAt: iso(request.appliesAt),
        closedAt: iso(request.closedAt),
        cancelledBy: request.cancelledBy,
        failureReason: request.failureReason,
    };
}

export function serializeSupportAccount({ user, mailEnabled, blockedReason, openRequest }: SupportAccountView) {
    return {
        id: user.id,
        name: user.name,
        email: user.email.toString(),
        emailVerified: user.emailVerifiedAt !== null,
        hasPassword: user.hasPassword(),
        googleLinked: user.google !== null,
        mailEnabled,
        blockedReason,
        openRequest: openRequest && serializeSupportRequest(openRequest),
    };
}

export function serializeReleaseNote(note: ReleaseNote) {
    return { date: civilToIso(note.date), text: note.text };
}

export function serializePendingReleaseNotes({ notes, through }: PendingReleaseNotes) {
    return { data: notes.map(serializeReleaseNote), through: through?.toISOString() ?? null };
}

export function serializeManagedReleaseNote(note: ReleaseNote) {
    return {
        id: note.id,
        date: civilToIso(note.date),
        text: note.text,
        status: note.status,
        announce: note.announce,
        createdAt: note.createdAt.toISOString(),
        updatedAt: note.updatedAt.toISOString(),
        firstPublishedAt: note.firstPublishedAt?.toISOString() ?? null,
    };
}
