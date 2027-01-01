import {
    SupportCanceller,
    SupportFailure,
    SupportKind,
    SupportRequest,
    SupportStatus,
} from "../../domain/entities/support-request.js";
import { HouseholdInvitation, INVITATION_ROLES } from "../../domain/entities/household-invitation.js";
import type { HouseholdInvitationRow } from "./schemas/index.js";
import { AccountTokenPurpose, type AccountToken } from "../../domain/entities/account-token.js";
import type { AccountTokenRow, FeedbackRow, ReleaseNoteRow, SupportRequestRow } from "./schemas/index.js";
import { Account } from "../../domain/entities/account.js";
import { AuditEntry } from "../../domain/entities/audit-entry.js";
import { SecurityAuditEntry } from "../../domain/entities/security-audit-entry.js";
import type { StoredAuditRecord } from "../../domain/repositories/audit-log-repository.js";
import {
    AuditOutcome,
    AuditReason,
    SecurityAuditEntity,
    isSecurityAuditAction,
} from "../../domain/security-audit-types.js";
import { Budget } from "../../domain/entities/budget.js";
import { Contact } from "../../domain/entities/contact.js";
import { Feedback } from "../../domain/entities/feedback.js";
import { ReleaseNote } from "../../domain/entities/release-note.js";
import { RecurringPayment } from "../../domain/entities/recurring-payment.js";
import { UserPreferences } from "../../domain/entities/user-preferences.js";
import { RefreshRevocationReason, RefreshSession } from "../../domain/entities/refresh-session.js";
import { DebtCollection } from "../../domain/entities/debt-collection.js";
import { HouseholdDebt } from "../../domain/entities/household-debt.js";
import { DomainValidationError } from "../../domain/errors.js";
import { HouseholdDebtCollection } from "../../domain/entities/household-debt-collection.js";
import { PersonalDebt } from "../../domain/entities/personal-debt.js";
import { CrossBalance } from "../../domain/entities/cross-balance.js";
import { DomainEvent } from "../../domain/entities/domain-event.js";
import type { JsonObject, StoredDomainEvent } from "../../domain/entities/domain-event.js";
import { isCustomPersonalCategory, type OwnCategory } from "../../domain/category-list.js";
import { ExpenseCategory } from "../../domain/entities/expense-category.js";
import { OTHERS_CATEGORY_ID } from "../../domain/expense-category-catalog.js";
import { ExpenseParticipation } from "../../domain/entities/expense-participation.js";
import { Expense } from "../../domain/entities/expense.js";
import { GroupMembership } from "../../domain/entities/group-membership.js";
import { Group } from "../../domain/entities/group.js";
import { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import { InvestmentContributionRecord } from "../../domain/entities/investment-contribution-record.js";
import { InvestmentReturnRecord } from "../../domain/entities/investment-return-record.js";
import { Investment } from "../../domain/entities/investment.js";
import { ShoppingList, ShoppingListItem } from "../../domain/entities/shopping-list.js";
import { LoanPayment } from "../../domain/entities/loan-payment.js";
import { Loan } from "../../domain/entities/loan.js";
import { Movement } from "../../domain/entities/movement.js";
import { Notification } from "../../domain/entities/notification.js";
import { SettlementPayment } from "../../domain/entities/settlement-payment.js";
import { SettlementTransition } from "../../domain/entities/settlement-transition.js";
import { User } from "../../domain/entities/user.js";
import {
    AccountType,
    GroupRole,
    InvestmentStatus,
    ShoppingListStatus,
    LoanStatus,
    MovementCategory,
    MovementType,
    NotificationType,
    PersonalDebtCancelReason,
    PersonalDebtOrigin,
    PersonalDebtStatus,
    HouseholdDebtStatus,
    DisputeResolution,
    PurchaseCycle,
    RecurringFrequency,
    SettlementStatus,
    UserRole,
    FeedbackStatus,
    ReleaseNoteStatus,
    FeedbackType,
} from "../../domain/enums.js";
import { DomainAggregate, DomainEventType } from "../../domain/domain-event-types.js";
import { civilToIso, parseCivilIso, type CivilDate } from "../../domain/civil-date.js";
import { PersistenceError } from "../../domain/errors.js";
import { Email } from "../../domain/value-objects/email.js";
import { Money } from "../../domain/value-objects/money.js";
import type {
    AccountRow,
    AuditLogRow,
    BudgetRow,
    ContactRow,
    RecurringPaymentRow,
    RefreshSessionRow,
    DebtCollectionRow,
    HouseholdDebtCollectionRow,
    HouseholdDebtRow,
    PersonalDebtRow,
    CrossBalanceRow,
    DomainEventRow,
    ExpenseCategoryRow,
    OwnCategoryRow,
    ExpenseParticipationRow,
    ExpenseRow,
    GroupMembershipRow,
    GroupRow,
    InstallmentPurchaseRow,
    InvestmentContributionRow,
    InvestmentReturnRow,
    InvestmentRow,
    ShoppingListItemRow,
    ShoppingListRow,
    LoanPaymentRow,
    LoanRow,
    MovementRow,
    NotificationRow,
    SettlementHistoryRow,
    SettlementRow,
    UserPreferencesRow,
    UserRow,
} from "./schemas/index.js";

// Los datos corruptos son un fallo del servidor: un DomainError original acabaría en un 4xx que culpa al cliente.
function rehydrate<T>(table: string, build: () => T): T {
    try {
        return build();
    } catch {
        throw new PersistenceError("stored row cannot be rehydrated", {
            cause: { sqlState: null, constraint: null, table },
        });
    }
}

function enumValue<E extends string>(values: readonly E[], raw: string): E {
    const match = values.find((value) => value === raw);
    if (match === undefined) throw new Error("unknown enum value");
    return match;
}

function validDate(value: Date): Date {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Error("invalid date");
    return value;
}

function optionalDate(value: Date | null): Date | null {
    return value === null ? null : validDate(value);
}

function civilDate(raw: string): CivilDate {
    const parsed = parseCivilIso(raw);
    if (parsed === null) throw new Error("invalid civil date");
    return parsed;
}

function cents(value: number): Money {
    return Money.fromCents(value);
}

export function toUserRow(user: User): UserRow {
    return {
        id: user.id,
        email: user.email.toString(),
        password_hash: user.passwordHash,
        name: user.name,
        role: user.role,
        created_at: user.createdAt,
        email_verified_at: user.emailVerifiedAt,
        credentials_changed_at: user.credentialsChangedAt,
        deleted_at: user.deletedAt,
        google_subject: user.google?.subject ?? null,
        google_email: user.google?.email ?? null,
        google_linked_at: user.google?.linkedAt ?? null,
    };
}

export function toUser(row: UserRow): User {
    return rehydrate("users", () =>
        User.restore({
            id: row.id,
            email: Email.create(row.email),
            passwordHash: row.password_hash,
            name: row.name,
            role: enumValue(Object.values(UserRole), row.role),
            createdAt: validDate(row.created_at),
            emailVerifiedAt: optionalDate(row.email_verified_at),
            credentialsChangedAt: optionalDate(row.credentials_changed_at),
            deletedAt: optionalDate(row.deleted_at),
            google:
                row.google_subject !== null && row.google_email !== null && row.google_linked_at !== null
                    ? {
                          subject: row.google_subject,
                          email: row.google_email,
                          linkedAt: validDate(row.google_linked_at),
                      }
                    : null,
        }),
    );
}

export function toAccountRow(account: Account): AccountRow {
    return {
        id: account.id,
        user_id: account.userId,
        name: account.name,
        type: account.type,
        balance_cents: account.currentBalance.amountInCents,
        credit_limit_cents: account.creditLimit?.amountInCents ?? null,
        cut_off_day: account.cutOffDay,
        payment_due_days: account.paymentDueDays,
        installment_reserved_cents: account.installmentReserved.amountInCents,
        cut_off_day_purchase_cycle: account.cutOffDayPurchaseCycle,
        created_at: account.createdAt,
    };
}

export function toAccount(row: AccountRow): Account {
    return rehydrate("accounts", () =>
        Account.restore({
            id: row.id,
            userId: row.user_id,
            name: row.name,
            type: enumValue(Object.values(AccountType), row.type),
            balance: cents(row.balance_cents),
            creditLimit: row.credit_limit_cents === null ? null : cents(row.credit_limit_cents),
            cutOffDay: row.cut_off_day,
            paymentDueDays: row.payment_due_days,
            cutOffDayPurchaseCycle:
                row.cut_off_day_purchase_cycle === null
                    ? null
                    : enumValue(Object.values(PurchaseCycle), row.cut_off_day_purchase_cycle),
            installmentReserved: cents(row.installment_reserved_cents),
            createdAt: validDate(row.created_at),
        }),
    );
}

// Con categoría propia la columna antigua guarda OTHER, que la versión anterior sí entiende.
function personalCategoryColumns(category: string | null): {
    category: string | null;
    categoria_propia_id: string | null;
} {
    return category !== null && isCustomPersonalCategory(category)
        ? { category: MovementCategory.OTHER, categoria_propia_id: category }
        : { category, categoria_propia_id: null };
}

function personalCategory(row: { category: string | null; categoria_propia_id: string | null }): string | null {
    if (row.categoria_propia_id !== null) return row.categoria_propia_id;
    return row.category === null ? null : enumValue(Object.values(MovementCategory), row.category);
}

export function toMovementRow(movement: Movement): MovementRow {
    return {
        id: movement.id,
        account_id: movement.accountId,
        destination_account_id: movement.destinationAccountId,
        type: movement.type,
        amount_cents: movement.amount.amountInCents,
        ...personalCategoryColumns(movement.category),
        description: movement.description,
        date: movement.date,
        created_at: movement.createdAt,
        installment_purchase_id: movement.installmentPurchaseId,
        installment_number: movement.installmentNumber,
        es_prestamo_efectivo: movement.isCashLoan,
        cobro_deuda_personal_id: movement.debtCollectionId,
        posted_date: movement.postedDate === null ? null : civilToIso(movement.postedDate),
        recurring_payment_id: movement.recurringPaymentId,
        occurrence_date: movement.occurrenceDate === null ? null : civilToIso(movement.occurrenceDate),
        billed_at_cut_off: movement.billedAtCutOff,
    };
}

export function toMovement(row: MovementRow): Movement {
    return rehydrate("movements", () =>
        Movement.restore({
            id: row.id,
            accountId: row.account_id,
            destinationAccountId: row.destination_account_id,
            type: enumValue(Object.values(MovementType), row.type),
            amount: cents(row.amount_cents),
            category: personalCategory(row),
            description: row.description,
            date: validDate(row.date),
            createdAt: validDate(row.created_at),
            installmentPurchaseId: row.installment_purchase_id,
            installmentNumber: row.installment_number,
            isCashLoan: row.es_prestamo_efectivo,
            debtCollectionId: row.cobro_deuda_personal_id,
            postedDate: row.posted_date === null ? null : civilDate(row.posted_date),
            recurringPaymentId: row.recurring_payment_id,
            occurrenceDate: row.occurrence_date === null ? null : civilDate(row.occurrence_date),
            billedAtCutOff: row.billed_at_cut_off,
        }),
    );
}

export function toPurchaseRow(purchase: InstallmentPurchase): InstallmentPurchaseRow {
    return {
        id: purchase.id,
        account_id: purchase.accountId,
        description: purchase.description,
        ...personalCategoryColumns(purchase.category),
        total_amount_cents: purchase.totalAmount.amountInCents,
        total_installments: purchase.totalInstallments,
        paid_installments: purchase.paidInstallments,
        advanced_installments: purchase.advancedInstallments,
        partial_paid_cents: purchase.partialPaidInCents,
        monthly_payment_cents: purchase.monthlyPayment.amountInCents,
        active: purchase.isActive,
        charge_day: purchase.chargeDay,
        next_charge_date: purchase.nextChargeDate === null ? null : civilToIso(purchase.nextChargeDate),
        start_date: purchase.startDate,
        created_at: purchase.createdAt,
        posted_date: purchase.postedDate === null ? null : civilToIso(purchase.postedDate),
    };
}

export function toPurchase(row: InstallmentPurchaseRow): InstallmentPurchase {
    return rehydrate("installment_purchases", () =>
        InstallmentPurchase.restore({
            id: row.id,
            accountId: row.account_id,
            description: row.description,
            category: personalCategory(row),
            totalAmount: cents(row.total_amount_cents),
            totalInstallments: row.total_installments,
            paidInstallments: row.paid_installments,
            advancedInstallments: row.advanced_installments,
            partialPaidInCents: row.partial_paid_cents,
            monthlyPayment: cents(row.monthly_payment_cents),
            active: row.active,
            chargeDay: row.charge_day,
            nextChargeDate: row.next_charge_date === null ? null : civilDate(row.next_charge_date),
            startDate: validDate(row.start_date),
            createdAt: validDate(row.created_at),
            postedDate: row.posted_date === null ? null : civilDate(row.posted_date),
        }),
    );
}

export function toGroupRow(group: Group): GroupRow {
    return {
        id: group.id,
        nombre: group.name,
        descripcion: group.description,
        creado_por: group.createdBy,
        creado_en: group.createdAt,
        actualizado_en: group.updatedAt,
        eliminado_en: group.deletedAt,
    };
}

export function toGroup(row: GroupRow): Group {
    return rehydrate("grupos_hogar", () =>
        Group.restore({
            id: row.id,
            name: row.nombre,
            description: row.descripcion,
            createdBy: row.creado_por,
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
            deletedAt: optionalDate(row.eliminado_en),
        }),
    );
}

export function toMembershipRow(membership: GroupMembership): GroupMembershipRow {
    return {
        grupo_id: membership.groupId,
        usuario_id: membership.userId,
        rol: membership.role,
        unido_en: membership.joinedAt,
    };
}

export function toMembership(row: GroupMembershipRow): GroupMembership {
    return rehydrate("miembros_grupo", () =>
        GroupMembership.restore({
            groupId: row.grupo_id,
            userId: row.usuario_id,
            role: enumValue(Object.values(GroupRole), row.rol),
            joinedAt: validDate(row.unido_en),
        }),
    );
}

export function toHouseholdInvitationRow(invitation: HouseholdInvitation): HouseholdInvitationRow {
    return {
        id: invitation.id,
        grupo_id: invitation.groupId,
        creada_por: invitation.createdBy,
        rol: invitation.role,
        codigo_hash: invitation.codeHash,
        creada_en: invitation.createdAt,
        expira_en: invitation.expiresAt,
        usada_en: invitation.usedAt,
        usada_por: invitation.usedBy,
        revocada_en: invitation.revokedAt,
    };
}

export function toHouseholdInvitation(row: HouseholdInvitationRow): HouseholdInvitation {
    return rehydrate("invitaciones_hogar", () =>
        HouseholdInvitation.restore({
            id: row.id,
            groupId: row.grupo_id,
            createdBy: row.creada_por,
            role: enumValue(INVITATION_ROLES, row.rol),
            codeHash: row.codigo_hash,
            createdAt: validDate(row.creada_en),
            expiresAt: validDate(row.expira_en),
            usedAt: optionalDate(row.usada_en),
            usedBy: row.usada_por,
            revokedAt: optionalDate(row.revocada_en),
        }),
    );
}

export function toExpenseCategoryRow(category: ExpenseCategory): ExpenseCategoryRow {
    return {
        id: category.id,
        nombre: category.name,
        creado_en: category.createdAt,
        actualizado_en: category.updatedAt,
    };
}

export function toExpenseCategory(row: ExpenseCategoryRow): ExpenseCategory {
    return rehydrate("categorias_gasto", () =>
        ExpenseCategory.restore({
            id: row.id,
            name: row.nombre,
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toOwnCategoryRow(category: OwnCategory): OwnCategoryRow {
    return {
        id: category.id,
        usuario_id: category.userId,
        grupo_id: category.groupId,
        base: category.base,
        nombre: category.name,
        archivada_en: category.archivedAt,
        creado_en: category.createdAt,
        actualizado_en: category.updatedAt,
    };
}

export function toOwnCategory(row: OwnCategoryRow): OwnCategory {
    return rehydrate("categorias_propias", () => ({
        id: row.id,
        userId: row.usuario_id,
        groupId: row.grupo_id,
        base: row.base,
        name: row.nombre,
        archivedAt: optionalDate(row.archivada_en),
        createdAt: validDate(row.creado_en),
        updatedAt: validDate(row.actualizado_en),
    }));
}

export function toExpenseRow(expense: Expense): ExpenseRow {
    return {
        id: expense.id,
        grupo_id: expense.groupId,
        folio: expense.folio,
        pagado_por: expense.paidBy,
        categoria_id: expense.customCategory ? OTHERS_CATEGORY_ID : expense.categoryId,
        categoria_propia_id: expense.customCategory ? expense.categoryId : null,
        lista_compras_id: expense.shoppingListId,
        descripcion: expense.description,
        notas: expense.notes,
        monto_centavos: expense.amount.amountInCents,
        fecha: expense.date,
        creado_en: expense.createdAt,
        actualizado_en: expense.updatedAt,
        eliminado_en: expense.deletedAt,
    };
}

export function toExpense(row: ExpenseRow): Expense {
    return rehydrate("gastos", () =>
        Expense.restore({
            id: row.id,
            groupId: row.grupo_id,
            folio: row.folio,
            paidBy: row.pagado_por,
            categoryId: row.categoria_propia_id ?? row.categoria_id,
            customCategory: row.categoria_propia_id !== null,
            shoppingListId: row.lista_compras_id,
            description: row.descripcion,
            notes: row.notas,
            amount: cents(row.monto_centavos),
            date: validDate(row.fecha),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
            deletedAt: optionalDate(row.eliminado_en),
        }),
    );
}

export function toParticipationRow(participation: ExpenseParticipation): ExpenseParticipationRow {
    return {
        id: participation.id,
        gasto_id: participation.expenseId,
        usuario_id: participation.userId,
        monto_centavos: participation.amount.amountInCents,
        creado_en: participation.createdAt,
        eliminado_en: participation.deletedAt,
    };
}

export function toParticipation(row: ExpenseParticipationRow): ExpenseParticipation {
    return rehydrate("participaciones_gasto", () =>
        ExpenseParticipation.restore({
            id: row.id,
            expenseId: row.gasto_id,
            userId: row.usuario_id,
            amount: cents(row.monto_centavos),
            createdAt: validDate(row.creado_en),
            deletedAt: optionalDate(row.eliminado_en),
        }),
    );
}

export function toSettlementRow(settlement: SettlementPayment): SettlementRow {
    return {
        id: settlement.id,
        grupo_id: settlement.groupId,
        de_usuario_id: settlement.fromUserId,
        para_usuario_id: settlement.toUserId,
        monto_centavos: settlement.amount.amountInCents,
        estado: settlement.status,
        notas: settlement.notes,
        pagado_en: settlement.paidAt,
        verificado_en: settlement.verifiedAt,
        creado_en: settlement.createdAt,
        actualizado_en: settlement.updatedAt,
        eliminado_en: settlement.deletedAt,
    };
}

export function toSettlement(row: SettlementRow): SettlementPayment {
    return rehydrate("liquidaciones", () =>
        SettlementPayment.restore({
            id: row.id,
            groupId: row.grupo_id,
            fromUserId: row.de_usuario_id,
            toUserId: row.para_usuario_id,
            amount: cents(row.monto_centavos),
            status: enumValue(Object.values(SettlementStatus), row.estado),
            notes: row.notas,
            paidAt: optionalDate(row.pagado_en),
            verifiedAt: optionalDate(row.verificado_en),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
            deletedAt: optionalDate(row.eliminado_en),
        }),
    );
}

export function toBudgetRow(budget: Budget): BudgetRow {
    return {
        id: budget.id,
        grupo_id: budget.groupId,
        categoria_id: budget.customCategory ? OTHERS_CATEGORY_ID : budget.categoryId,
        categoria_propia_id: budget.customCategory ? budget.categoryId : null,
        creado_por: budget.createdBy,
        monto_limite_centavos: budget.limitAmount.amountInCents,
        periodo_inicio: budget.periodStart,
        periodo_fin: budget.periodEnd,
        creado_en: budget.createdAt,
    };
}

export function toBudget(row: BudgetRow): Budget {
    return rehydrate("presupuestos", () =>
        Budget.restore({
            id: row.id,
            groupId: row.grupo_id,
            categoryId: row.categoria_propia_id ?? row.categoria_id,
            customCategory: row.categoria_propia_id !== null,
            createdBy: row.creado_por,
            limitAmountInCents: row.monto_limite_centavos,
            periodStart: validDate(row.periodo_inicio),
            periodEnd: validDate(row.periodo_fin),
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toLoanRow(loan: Loan): LoanRow {
    const props = loan.toProps();
    return {
        id: props.id,
        grupo_id: props.groupId,
        prestamista_id: props.lenderId,
        prestatario_id: props.borrowerId,
        creado_por: props.createdBy,
        monto_centavos: props.loanedAmountInCents,
        saldo_centavos: props.remainingInCents,
        descripcion: props.description,
        estado: props.status,
        fecha: props.date,
        liquidado_en: props.settledAt,
        liquidado_por: props.settledBy,
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toLoan(row: LoanRow): Loan {
    return rehydrate("prestamos", () =>
        Loan.restore({
            id: row.id,
            groupId: row.grupo_id,
            lenderId: row.prestamista_id,
            borrowerId: row.prestatario_id,
            createdBy: row.creado_por,
            loanedAmountInCents: row.monto_centavos,
            remainingInCents: row.saldo_centavos,
            description: row.descripcion,
            status: enumValue(Object.values(LoanStatus), row.estado),
            date: validDate(row.fecha),
            settledAt: optionalDate(row.liquidado_en),
            settledBy: row.liquidado_por,
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toLoanPaymentRow(payment: LoanPayment): LoanPaymentRow {
    return {
        id: payment.id,
        prestamo_id: payment.loanId,
        grupo_id: payment.groupId,
        pagado_por: payment.paidBy,
        monto_centavos: payment.amount.amountInCents,
        saldo_posterior_centavos: payment.remainingAfter.amountInCents,
        creado_en: payment.createdAt,
    };
}

export function toLoanPayment(row: LoanPaymentRow): LoanPayment {
    return rehydrate("abonos_prestamo", () =>
        LoanPayment.restore({
            id: row.id,
            loanId: row.prestamo_id,
            groupId: row.grupo_id,
            paidBy: row.pagado_por,
            amountInCents: row.monto_centavos,
            remainingAfterInCents: row.saldo_posterior_centavos,
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toInvestmentRow(investment: Investment): InvestmentRow {
    const props = investment.toProps();
    return {
        id: props.id,
        grupo_id: props.groupId,
        creado_por: props.createdBy,
        nombre: props.name,
        rendimiento_esperado: props.expectedReturn,
        estado: props.status,
        invertido_centavos: props.investedInCents,
        rendimiento_total_centavos: props.totalReturnInCents,
        fecha: props.date,
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toInvestment(row: InvestmentRow): Investment {
    return rehydrate("inversiones", () =>
        Investment.restore({
            id: row.id,
            groupId: row.grupo_id,
            createdBy: row.creado_por,
            name: row.nombre,
            expectedReturn: row.rendimiento_esperado,
            status: enumValue(Object.values(InvestmentStatus), row.estado),
            investedInCents: row.invertido_centavos,
            totalReturnInCents: row.rendimiento_total_centavos,
            date: validDate(row.fecha),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toInvestmentContributionRow(contribution: InvestmentContributionRecord): InvestmentContributionRow {
    return {
        id: contribution.id,
        inversion_id: contribution.investmentId,
        grupo_id: contribution.groupId,
        usuario_id: contribution.userId,
        monto_centavos: contribution.amount.amountInCents,
        creado_en: contribution.createdAt,
    };
}

export function toInvestmentContribution(row: InvestmentContributionRow): InvestmentContributionRecord {
    return rehydrate("aportes_inversion", () =>
        InvestmentContributionRecord.restore({
            id: row.id,
            investmentId: row.inversion_id,
            groupId: row.grupo_id,
            userId: row.usuario_id,
            amountInCents: row.monto_centavos,
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toInvestmentReturnRow(record: InvestmentReturnRecord): InvestmentReturnRow {
    return {
        id: record.id,
        inversion_id: record.investmentId,
        grupo_id: record.groupId,
        registrado_por: record.registeredBy,
        monto_centavos: record.amountInCents,
        descripcion: record.description,
        creado_en: record.createdAt,
    };
}

export function toInvestmentReturn(row: InvestmentReturnRow): InvestmentReturnRecord {
    return rehydrate("rendimientos_inversion", () =>
        InvestmentReturnRecord.restore({
            id: row.id,
            investmentId: row.inversion_id,
            groupId: row.grupo_id,
            registeredBy: row.registrado_por,
            amountInCents: row.monto_centavos,
            description: row.descripcion,
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toCrossBalance(row: CrossBalanceRow): CrossBalance {
    return rehydrate("saldos_cruzados", () =>
        CrossBalance.restore({
            groupId: row.grupo_id,
            userAId: row.usuario_a_id,
            userBId: row.usuario_b_id,
            amount: Money.fromCents(row.monto_centavos),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toSettlementTransitionRow(entry: SettlementTransition): SettlementHistoryRow {
    return {
        id: entry.id,
        liquidacion_id: entry.settlementId,
        estado_anterior: entry.fromStatus,
        estado_nuevo: entry.toStatus,
        actor_id: entry.actorUserId,
        notas: entry.notes,
        creado_en: entry.createdAt,
    };
}

export function toSettlementTransition(row: SettlementHistoryRow): SettlementTransition {
    return rehydrate("liquidacion_historial", () =>
        SettlementTransition.restore({
            id: row.id,
            settlementId: row.liquidacion_id,
            fromStatus:
                row.estado_anterior === null ? null : enumValue(Object.values(SettlementStatus), row.estado_anterior),
            toStatus: enumValue(Object.values(SettlementStatus), row.estado_nuevo),
            actorUserId: row.actor_id,
            notes: row.notas,
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toNotificationRow(notification: Notification): NotificationRow {
    return {
        id: notification.id,
        usuario_id: notification.userId,
        tipo: notification.type,
        liquidacion_id: notification.settlementId,
        grupo_id: notification.groupId,
        historial_id: notification.historyEntryId,
        actor_id: notification.actorUserId,
        cuenta_id: notification.accountId,
        fecha_corte: notification.cutOffDate,
        deuda_hogar_id: notification.householdDebtId,
        clave_origen: notification.originKey,
        fecha_vencimiento: notification.dueDate,
        pago_recurrente_id: notification.recurringPaymentId,
        deuda_personal_id: notification.personalDebtId,
        novedad_id: notification.releaseNoteId,
        monto_centavos: notification.amountInCents,
        mensaje: notification.message,
        leida_en: notification.readAt,
        creado_en: notification.createdAt,
    };
}

export function toNotification(row: NotificationRow): Notification {
    return rehydrate("notificaciones", () =>
        Notification.restore({
            id: row.id,
            userId: row.usuario_id,
            type: enumValue(Object.values(NotificationType), row.tipo),
            settlementId: row.liquidacion_id,
            groupId: row.grupo_id,
            historyEntryId: row.historial_id,
            actorUserId: row.actor_id,
            accountId: row.cuenta_id,
            cutOffDate: row.fecha_corte,
            householdDebtId: row.deuda_hogar_id,
            originKey: row.clave_origen,
            dueDate: row.fecha_vencimiento,
            recurringPaymentId: row.pago_recurrente_id,
            personalDebtId: row.deuda_personal_id,
            releaseNoteId: row.novedad_id,
            amountInCents: row.monto_centavos,
            message: row.mensaje,
            readAt: optionalDate(row.leida_en),
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toDomainEventRow(event: DomainEvent): DomainEventRow {
    return {
        id: event.id,
        tipo: event.type,
        agregado: event.aggregate,
        agregado_id: event.aggregateId,
        grupo_id: event.groupId,
        actor_id: event.actorId,
        ip: event.ipAddress,
        ocurrido_en: event.occurredAt,
        payload: event.payload,
        antes: event.before,
        despues: event.after,
    };
}

export function toStoredDomainEvent(row: DomainEventRow): StoredDomainEvent {
    return rehydrate("eventos_dominio", () => {
        const type = enumValue(Object.values(DomainEventType), row.tipo);
        const sequence = Number(row.seq);
        if (!Number.isSafeInteger(sequence)) throw new Error("invalid sequence");
        return {
            sequence,
            event: DomainEvent.restore({
                id: row.id,
                type,
                aggregate: enumValue(Object.values(DomainAggregate), row.agregado),
                aggregateId: row.agregado_id,
                groupId: row.grupo_id,
                actorId: row.actor_id,
                ipAddress: row.ip,
                occurredAt: validDate(row.ocurrido_en),
                payload: row.payload as JsonObject,
                before: row.antes as JsonObject | null,
                after: row.despues as JsonObject | null,
            }),
        };
    });
}

export function toAuditLogRow(entry: AuditEntry): AuditLogRow {
    return {
        id: entry.id,
        evento_id: entry.eventId,
        accion: entry.action,
        entidad: entry.entity,
        entidad_id: entry.entityId,
        grupo_id: entry.groupId,
        actor_id: entry.actorId,
        ip: entry.ipAddress,
        ocurrido_en: entry.occurredAt,
        antes: entry.before,
        despues: entry.after,
        resultado: "success",
        motivo: null,
        recurso: null,
        sujeto: null,
    };
}

export function toSecurityAuditRow(entry: SecurityAuditEntry): AuditLogRow {
    return {
        id: entry.id,
        evento_id: null,
        accion: entry.action,
        entidad: entry.entity,
        entidad_id: entry.entityId,
        grupo_id: null,
        actor_id: entry.actorId,
        ip: entry.ipAddress,
        ocurrido_en: entry.occurredAt,
        antes: null,
        despues: null,
        resultado: entry.outcome,
        motivo: entry.reason,
        recurso: entry.resource,
        sujeto: entry.subject,
    };
}

function requireValue<T>(value: T | null): T {
    if (value === null) throw new Error("missing value");
    return value;
}

export function toStoredAuditRecord(row: AuditLogRow): StoredAuditRecord {
    return rehydrate("audit_logs", () => {
        const sequence = Number(row.seq);
        if (!Number.isSafeInteger(sequence)) throw new Error("invalid sequence");
        if (isSecurityAuditAction(row.accion)) {
            if (row.evento_id !== null || row.grupo_id !== null || row.antes !== null || row.despues !== null) {
                throw new Error("incoherent security row");
            }
            return {
                kind: "security" as const,
                sequence,
                entry: SecurityAuditEntry.restore({
                    id: row.id,
                    action: row.accion,
                    entity: enumValue(Object.values(SecurityAuditEntity), row.entidad),
                    entityId: row.entidad_id,
                    actorId: row.actor_id,
                    ipAddress: row.ip,
                    occurredAt: validDate(row.ocurrido_en),
                    outcome: enumValue(Object.values(AuditOutcome), row.resultado),
                    reason: row.motivo === null ? null : enumValue(Object.values(AuditReason), row.motivo),
                    resource: row.recurso,
                    subject: row.sujeto,
                }),
            };
        }
        if (row.resultado !== "success" || row.motivo !== null || row.recurso !== null || row.sujeto !== null) {
            throw new Error("incoherent domain row");
        }
        return {
            kind: "domain" as const,
            sequence,
            entry: AuditEntry.restore({
                id: row.id,
                eventId: requireValue(row.evento_id),
                action: enumValue(Object.values(DomainEventType), row.accion),
                entity: enumValue(Object.values(DomainAggregate), row.entidad),
                entityId: requireValue(row.entidad_id),
                groupId: row.grupo_id,
                actorId: requireValue(row.actor_id),
                ipAddress: row.ip,
                occurredAt: validDate(row.ocurrido_en),
                before: row.antes as JsonObject | null,
                after: row.despues as JsonObject | null,
            }),
        };
    });
}

export function toShoppingListRow(list: ShoppingList): ShoppingListRow {
    const props = list.toProps();
    return {
        id: props.id,
        grupo_id: props.groupId,
        creado_por: props.createdBy,
        nombre: props.name,
        estado: props.status,
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toShoppingList(row: ShoppingListRow): ShoppingList {
    return rehydrate("listas_compras", () =>
        ShoppingList.restore({
            id: row.id,
            groupId: row.grupo_id,
            createdBy: row.creado_por,
            name: row.nombre,
            status: enumValue(Object.values(ShoppingListStatus), row.estado),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toShoppingListItemRow(item: ShoppingListItem): ShoppingListItemRow {
    const props = item.toProps();
    return {
        id: props.id,
        lista_id: props.listId,
        grupo_id: props.groupId,
        agregado_por: props.addedBy,
        nombre: props.name,
        cantidad: props.quantity,
        precio_estimado_centavos: props.estimatedPriceInCents,
        comprado_por: props.purchasedBy,
        precio_compra_centavos: props.purchasedPriceInCents,
        comprado_en: props.purchasedAt,
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toShoppingListItem(row: ShoppingListItemRow): ShoppingListItem {
    return rehydrate("items_lista_compras", () =>
        ShoppingListItem.restore({
            id: row.id,
            listId: row.lista_id,
            groupId: row.grupo_id,
            addedBy: row.agregado_por,
            name: row.nombre,
            quantity: row.cantidad,
            estimatedPriceInCents: row.precio_estimado_centavos,
            purchasedBy: row.comprado_por,
            purchasedPriceInCents: row.precio_compra_centavos,
            purchasedAt: row.comprado_en === null ? null : validDate(row.comprado_en),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toContactRow(contact: Contact): ContactRow {
    const props = contact.toProps();
    return {
        id: props.id,
        usuario_id: props.ownerUserId,
        nombre: props.name,
        nombre_normalizado: contact.normalizedName,
        correo: props.email === null ? null : props.email.toString(),
        archivado_en: props.archivedAt,
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toContact(row: ContactRow): Contact {
    return rehydrate("contactos", () =>
        Contact.restore({
            id: row.id,
            ownerUserId: row.usuario_id,
            name: row.nombre,
            email: row.correo === null ? null : Email.create(row.correo),
            archivedAt: optionalDate(row.archivado_en),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

const dueDateColumn = (date: CivilDate | null): string | null => (date === null ? null : civilToIso(date));

function optionalCivilDate(value: string | null): CivilDate | null {
    if (value === null) return null;
    const date = parseCivilIso(value);
    if (date === null) throw new DomainValidationError(`invalid civil date ${value}`);
    return date;
}

export function toPersonalDebtRow(debt: PersonalDebt): PersonalDebtRow {
    const props = debt.toProps();
    return {
        id: props.id,
        acreedor_id: props.creditorUserId,
        contacto_id: props.contactId,
        concepto: props.concept,
        monto_centavos: props.amountInCents,
        cobrado_centavos: props.collectedInCents,
        estado: props.status,
        origen: props.origin,
        movimiento_id: props.movementId,
        compra_plazos_id: props.purchaseId,
        cuenta_acreedor_id: props.creditorAccountId,
        fecha: props.date,
        fecha_vencimiento: dueDateColumn(props.dueDate),
        cuotas_total: props.installmentCount,
        cuotas_cargadas: props.chargedInstallments,
        cuotas_adelantadas: props.advancedInstallments,
        cancelacion_motivo: props.cancelReason,
        cobrado_antes_cancelar_centavos: props.collectedBeforeCancelInCents,
        clave_idempotencia: props.idempotencyKey,
        huella: props.fingerprint,
        liquidada_en: props.settledAt,
        cancelada_en: props.cancelledAt,
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toPersonalDebt(row: PersonalDebtRow): PersonalDebt {
    return rehydrate("deudas_personales", () =>
        PersonalDebt.restore({
            id: row.id,
            creditorUserId: row.acreedor_id,
            contactId: row.contacto_id,
            concept: row.concepto,
            amountInCents: row.monto_centavos,
            collectedInCents: row.cobrado_centavos,
            status: enumValue(Object.values(PersonalDebtStatus), row.estado),
            origin: enumValue(Object.values(PersonalDebtOrigin), row.origen),
            movementId: row.movimiento_id,
            purchaseId: row.compra_plazos_id,
            creditorAccountId: row.cuenta_acreedor_id,
            date: validDate(row.fecha),
            dueDate: optionalCivilDate(row.fecha_vencimiento),
            installmentCount: row.cuotas_total,
            chargedInstallments: row.cuotas_cargadas,
            advancedInstallments: row.cuotas_adelantadas,
            cancelReason:
                row.cancelacion_motivo === null
                    ? null
                    : enumValue(Object.values(PersonalDebtCancelReason), row.cancelacion_motivo),
            collectedBeforeCancelInCents: row.cobrado_antes_cancelar_centavos,
            idempotencyKey: row.clave_idempotencia,
            fingerprint: row.huella,
            settledAt: optionalDate(row.liquidada_en),
            cancelledAt: optionalDate(row.cancelada_en),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toDebtCollectionRow(collection: DebtCollection): DebtCollectionRow {
    return {
        id: collection.id,
        deuda_id: collection.debtId,
        monto_centavos: collection.amountInCents,
        cuenta_destino_id: collection.accountId,
        nota: collection.note,
        clave_idempotencia: collection.idempotencyKey,
        huella: collection.fingerprint,
        creado_en: collection.createdAt,
    };
}

export function toDebtCollection(row: DebtCollectionRow): DebtCollection {
    return rehydrate("cobros_deuda_personal", () =>
        DebtCollection.restore({
            id: row.id,
            debtId: row.deuda_id,
            amountInCents: row.monto_centavos,
            accountId: row.cuenta_destino_id,
            note: row.nota,
            idempotencyKey: row.clave_idempotencia,
            fingerprint: row.huella,
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toHouseholdDebtRow(debt: HouseholdDebt): HouseholdDebtRow {
    const props = debt.toProps();
    return {
        id: props.id,
        grupo_id: props.groupId,
        gasto_id: props.expenseId,
        acreedor_id: props.creditorUserId,
        deudor_id: props.debtorUserId,
        creado_por: props.createdBy,
        concepto: props.concept,
        notas: props.notes,
        monto_centavos: props.amountInCents,
        cobrado_centavos: props.collectedInCents,
        estado: props.status,
        disputa_motivo: props.disputeReason,
        disputada_en: props.disputedAt,
        disputa_resolucion: props.disputeResolution,
        clave_idempotencia: props.idempotencyKey,
        huella: props.fingerprint,
        liquidada_en: props.settledAt,
        cancelada_en: props.cancelledAt,
        fecha_vencimiento: dueDateColumn(props.dueDate),
        creado_en: props.createdAt,
        actualizado_en: props.updatedAt,
    };
}

export function toHouseholdDebt(row: HouseholdDebtRow): HouseholdDebt {
    return rehydrate("deudas_hogar", () =>
        HouseholdDebt.restore({
            id: row.id,
            groupId: row.grupo_id,
            expenseId: row.gasto_id,
            creditorUserId: row.acreedor_id,
            debtorUserId: row.deudor_id,
            createdBy: row.creado_por,
            concept: row.concepto,
            notes: row.notas,
            amountInCents: row.monto_centavos,
            collectedInCents: row.cobrado_centavos,
            status: enumValue(Object.values(HouseholdDebtStatus), row.estado),
            disputeReason: row.disputa_motivo,
            disputedAt: optionalDate(row.disputada_en),
            disputeResolution:
                row.disputa_resolucion === null
                    ? null
                    : enumValue(Object.values(DisputeResolution), row.disputa_resolucion),
            dueDate: optionalCivilDate(row.fecha_vencimiento),
            idempotencyKey: row.clave_idempotencia,
            fingerprint: row.huella,
            settledAt: optionalDate(row.liquidada_en),
            cancelledAt: optionalDate(row.cancelada_en),
            createdAt: validDate(row.creado_en),
            updatedAt: validDate(row.actualizado_en),
        }),
    );
}

export function toHouseholdDebtCollectionRow(collection: HouseholdDebtCollection): HouseholdDebtCollectionRow {
    return {
        id: collection.id,
        deuda_id: collection.debtId,
        grupo_id: collection.groupId,
        monto_centavos: collection.amountInCents,
        restante_despues_centavos: collection.remainingAfterInCents,
        cobrado_por: collection.collectedBy,
        clave_idempotencia: collection.idempotencyKey,
        huella: collection.fingerprint,
        creado_en: collection.createdAt,
    };
}

export function toHouseholdDebtCollection(row: HouseholdDebtCollectionRow): HouseholdDebtCollection {
    return rehydrate("cobros_deuda_hogar", () =>
        HouseholdDebtCollection.restore({
            id: row.id,
            debtId: row.deuda_id,
            groupId: row.grupo_id,
            amountInCents: row.monto_centavos,
            remainingAfterInCents: row.restante_despues_centavos,
            collectedBy: row.cobrado_por,
            idempotencyKey: row.clave_idempotencia,
            fingerprint: row.huella,
            createdAt: validDate(row.creado_en),
        }),
    );
}

export function toRecurringPaymentRow(payment: RecurringPayment): RecurringPaymentRow {
    return {
        id: payment.id,
        user_id: payment.userId,
        account_id: payment.accountId,
        name: payment.name,
        amount_cents: payment.amount.amountInCents,
        frequency: payment.frequency,
        pay_day: payment.payDay,
        pay_month: payment.payMonth,
        start_date: civilToIso(payment.startDate),
        ...personalCategoryColumns(payment.category),
        processing_days: payment.processingDays,
        created_at: payment.createdAt,
        updated_at: payment.updatedAt,
    };
}

export function toRecurringPayment(row: RecurringPaymentRow): RecurringPayment {
    return rehydrate("pagos_recurrentes", () =>
        RecurringPayment.restore({
            id: row.id,
            userId: row.user_id,
            accountId: row.account_id,
            name: row.name,
            amount: cents(row.amount_cents),
            frequency: enumValue(Object.values(RecurringFrequency), row.frequency),
            payDay: row.pay_day,
            payMonth: row.pay_month,
            startDate: civilDate(row.start_date),
            category: personalCategory(row),
            processingDays: row.processing_days,
            createdAt: validDate(row.created_at),
            updatedAt: validDate(row.updated_at),
        }),
    );
}

export function toRefreshSessionRow(session: RefreshSession): RefreshSessionRow {
    return {
        id: session.id,
        family_id: session.familyId,
        user_id: session.userId,
        token_hash: session.tokenHash,
        created_at: session.createdAt,
        expires_at: session.expiresAt,
        family_started_at: session.familyStartedAt,
        used_at: session.usedAt,
        parent_id: session.parentId,
        revoked_at: session.revokedAt,
        revoked_reason: session.revokedReason,
        access_token_id: session.accessTokenId,
        access_expires_at: session.accessExpiresAt,
    };
}

export function toRefreshSession(row: RefreshSessionRow): RefreshSession {
    return rehydrate("sesiones_refresco", () =>
        RefreshSession.restore({
            id: row.id,
            familyId: row.family_id,
            userId: row.user_id,
            tokenHash: row.token_hash,
            createdAt: validDate(row.created_at),
            expiresAt: validDate(row.expires_at),
            familyStartedAt: validDate(row.family_started_at),
            usedAt: optionalDate(row.used_at),
            parentId: row.parent_id,
            revokedAt: optionalDate(row.revoked_at),
            revokedReason:
                row.revoked_reason === null
                    ? null
                    : enumValue(Object.values(RefreshRevocationReason), row.revoked_reason),
            accessTokenId: row.access_token_id,
            accessExpiresAt: validDate(row.access_expires_at),
        }),
    );
}

export function toUserPreferencesRow(preferences: UserPreferences): UserPreferencesRow {
    if (preferences.updatedAt === null) throw new PersistenceError("preferences without updatedAt cannot be stored");
    return { user_id: preferences.userId, preferences: preferences.explicit, updated_at: preferences.updatedAt };
}

// Lectura tolerante: `restore` descarta lo que ya no es válido en lugar de fallar.
export function toUserPreferences(row: UserPreferencesRow): UserPreferences {
    return rehydrate("preferencias_usuario", () =>
        UserPreferences.restore({ userId: row.user_id, raw: row.preferences, updatedAt: validDate(row.updated_at) }),
    );
}

export function toAccountTokenRow(token: AccountToken): AccountTokenRow {
    return {
        id: token.id,
        user_id: token.userId,
        purpose: token.purpose,
        token_hash: token.tokenHash,
        email: token.email,
        created_at: token.createdAt,
        expires_at: token.expiresAt,
        used_at: token.usedAt,
        attempts: token.attempts,
    };
}

export function toAccountToken(row: AccountTokenRow): AccountToken {
    return rehydrate("tokens_cuenta", () => ({
        id: row.id,
        userId: row.user_id,
        purpose: enumValue(Object.values(AccountTokenPurpose), row.purpose),
        tokenHash: row.token_hash,
        email: row.email,
        createdAt: validDate(row.created_at),
        expiresAt: validDate(row.expires_at),
        usedAt: optionalDate(row.used_at),
        attempts: row.attempts,
    }));
}

export function toSupportRequestRow(request: SupportRequest): SupportRequestRow {
    const props = request.toProps();
    return {
        id: props.id,
        user_id: props.userId,
        requested_by: props.requestedBy,
        kind: props.kind,
        status: props.status,
        reason: props.reason,
        previous_email: props.previousEmail,
        new_email: props.newEmail,
        created_at: props.createdAt,
        expires_at: props.expiresAt,
        confirmed_at: props.confirmedAt,
        notice_sent_at: props.noticeSentAt,
        applies_at: props.appliesAt,
        closed_at: props.closedAt,
        cancelled_by: props.cancelledBy,
        failure_reason: props.failureReason,
        delivery_attempts: props.deliveryAttempts,
        next_attempt_at: props.nextAttemptAt,
        delivered_at: props.deliveredAt,
        previous_notice_pending: props.previousNoticePending,
    };
}

export function toSupportRequest(row: SupportRequestRow): SupportRequest {
    return rehydrate("solicitudes_soporte", () =>
        SupportRequest.restore({
            id: row.id,
            userId: row.user_id,
            requestedBy: row.requested_by,
            kind: enumValue(Object.values(SupportKind), row.kind),
            status: enumValue(Object.values(SupportStatus), row.status),
            reason: row.reason,
            previousEmail: row.previous_email,
            newEmail: row.new_email,
            createdAt: validDate(row.created_at),
            expiresAt: optionalDate(row.expires_at),
            confirmedAt: optionalDate(row.confirmed_at),
            noticeSentAt: optionalDate(row.notice_sent_at),
            appliesAt: optionalDate(row.applies_at),
            closedAt: optionalDate(row.closed_at),
            cancelledBy:
                row.cancelled_by === null ? null : enumValue(Object.values(SupportCanceller), row.cancelled_by),
            failureReason:
                row.failure_reason === null ? null : enumValue(Object.values(SupportFailure), row.failure_reason),
            deliveryAttempts: row.delivery_attempts,
            nextAttemptAt: optionalDate(row.next_attempt_at),
            deliveredAt: optionalDate(row.delivered_at),
            previousNoticePending: row.previous_notice_pending,
        }),
    );
}

export function toFeedbackRow(feedback: Feedback): FeedbackRow {
    const props = feedback.toProps();
    return {
        id: props.id,
        usuario_id: props.userId,
        tipo: props.type,
        mensaje: props.message,
        pantalla: props.page,
        version_app: props.appVersion,
        navegador: props.userAgent,
        pantalla_ancho: props.screenWidth,
        pantalla_alto: props.screenHeight,
        estado: props.status,
        created_at: props.createdAt,
        estado_cambiado_at: props.statusChangedAt,
    };
}

export function toFeedback(row: FeedbackRow): Feedback {
    return rehydrate("comentarios_usuario", () =>
        Feedback.restore({
            id: row.id,
            userId: row.usuario_id,
            type: enumValue(Object.values(FeedbackType), row.tipo),
            message: row.mensaje,
            page: row.pantalla,
            appVersion: row.version_app,
            userAgent: row.navegador,
            screenWidth: row.pantalla_ancho,
            screenHeight: row.pantalla_alto,
            status: enumValue(Object.values(FeedbackStatus), row.estado),
            createdAt: validDate(row.created_at),
            statusChangedAt: optionalDate(row.estado_cambiado_at),
        }),
    );
}

export function toReleaseNoteRow(note: ReleaseNote): ReleaseNoteRow {
    const props = note.toProps();
    return {
        id: props.id,
        fecha: civilToIso(props.date),
        texto: props.text,
        estado: props.status,
        avisar: props.announce,
        created_at: props.createdAt,
        updated_at: props.updatedAt,
        primera_publicacion_at: props.firstPublishedAt,
    };
}

export function toReleaseNote(row: ReleaseNoteRow): ReleaseNote {
    return ReleaseNote.restore({
        id: row.id,
        date: civilDate(row.fecha),
        text: row.texto,
        status: enumValue(Object.values(ReleaseNoteStatus), row.estado),
        announce: row.avisar,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        firstPublishedAt: row.primera_publicacion_at,
    });
}
