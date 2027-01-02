export class DomainError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = this.constructor.name;
    }
}

export class NegativeBalanceError extends DomainError {
    constructor(
        message: string,
        readonly availableInCents?: number,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }
}
export class CreditLimitExceededError extends DomainError {
    constructor(
        message: string,
        readonly availableInCents?: number,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }
}
export class InvalidMovementAmountError extends DomainError {}
export class ExpenseSplitMismatchError extends DomainError {
    constructor(
        message: string,
        readonly field: "split" | "participants" = "split",
    ) {
        super(message);
    }
}
export class DuplicateGroupMembershipError extends DomainError {}
export class InvalidInstallmentPurchaseError extends DomainError {}
export class InvalidLoanError extends DomainError {}
// Subclase de InvalidLoanError para que quien ya la capturaba siga funcionando; HTTP la traduce a 409.
export class LoanAlreadySettledError extends InvalidLoanError {}
export class InvalidBudgetPeriodError extends DomainError {}
export class UnauthorizedGroupActionError extends DomainError {}
export class NotFoundError extends DomainError {}
export class InvitationNotAvailableError extends NotFoundError {
    constructor() {
        super("invitation not available");
    }
}
export class DomainValidationError extends DomainError {}
export type InvalidTransferField = "destinationAccountId" | "category";
export class InvalidTransferError extends DomainError {
    constructor(
        message: string,
        readonly field?: InvalidTransferField,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }
}
export class InvalidExpenseError extends DomainError {}
export class EmailAlreadyRegisteredError extends DomainError {}
export class InvalidCredentialsError extends DomainError {
    constructor(
        message: string,
        readonly reason: "unknown_subject" | "bad_password" = "bad_password",
        readonly userId: string | null = null,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }
}
export class BusinessConflictError extends DomainError {}
export const RELEASE_NOTE_CONFLICT_REASONS = ["date_taken", "published", "announce_locked"] as const;
export type ReleaseNoteConflictReason = (typeof RELEASE_NOTE_CONFLICT_REASONS)[number];
export class ReleaseNoteConflictError extends BusinessConflictError {
    constructor(readonly reason: ReleaseNoteConflictReason) {
        super(reason);
    }
}
export const BULK_COLLECTION_CONFLICT_REASONS = [
    "debts_changed",
    "nothing_to_collect",
    "amount_exceeds_balance",
    "too_many_debts",
] as const;
export type BulkCollectionConflictReason = (typeof BULK_COLLECTION_CONFLICT_REASONS)[number];
export class BulkCollectionConflictError extends BusinessConflictError {
    constructor(
        readonly reason: BulkCollectionConflictReason,
        readonly limit?: number,
    ) {
        super(reason);
    }
}
export const ACCOUNT_DELETION_BLOCK_REASONS = ["last_system_admin", "last_group_admin"] as const;
export type AccountDeletionBlockReason = (typeof ACCOUNT_DELETION_BLOCK_REASONS)[number];
export class AccountDeletionBlockedError extends BusinessConflictError {
    constructor(
        readonly reason: AccountDeletionBlockReason,
        readonly groupIds: readonly string[] = [],
    ) {
        super(reason);
    }
}
export const LIMITED_RESOURCES = [
    "accounts",
    "households",
    "installment_purchases",
    "household_members",
    "household_invitations",
    "budgets",
    "shopping_lists",
    "shopping_list_items",
    "loans",
    "investments",
    "contacts_active",
    "contacts_total",
    "recurring_payments",
    "personal_debts",
    "household_debts",
    "household_debts_per_creditor",
    "personal_debt_collections",
    "household_debt_collections",
    "household_categories",
    "household_categories_total",
    "personal_categories",
    "personal_categories_total",
] as const;
export type LimitedResource = (typeof LIMITED_RESOURCES)[number];
export class ResourceLimitError extends BusinessConflictError {
    constructor(
        readonly resource: LimitedResource,
        readonly limit: number,
    ) {
        super("resource limit reached");
    }
}
export const CATEGORY_CONFLICT_REASONS = [
    "name_taken",
    "name_archived",
    "category_protected",
    "category_in_use",
] as const;
export type CategoryConflictReason = (typeof CATEGORY_CONFLICT_REASONS)[number];
export class CategoryConflictError extends BusinessConflictError {
    constructor(
        readonly reason: CategoryConflictReason,
        readonly detail: { categoryId?: string; count?: number } = {},
    ) {
        super(reason);
    }
}
export class NoBalanceToSettleError extends BusinessConflictError {}
export class DebtAlreadySettledError extends BusinessConflictError {}
export class SettlementExceedsDebtError extends BusinessConflictError {}
export class LoanPaymentExceedsBalanceError extends BusinessConflictError {}
export class InvestmentNotActiveError extends BusinessConflictError {}
export class ShoppingListNotOpenError extends BusinessConflictError {}
export class ShoppingListItemAlreadyPurchasedError extends BusinessConflictError {}
export class InvalidSettlementTransitionError extends BusinessConflictError {}
export class PersonalDebtPaymentExceedsBalanceError extends BusinessConflictError {}
export class IdempotencyConflictError extends BusinessConflictError {}
export class CashLoanNotCancellableError extends BusinessConflictError {}
export class InvalidPersonalDebtTransitionError extends BusinessConflictError {}
export class HouseholdDebtPaymentExceedsBalanceError extends BusinessConflictError {}
export class InvalidHouseholdDebtTransitionError extends BusinessConflictError {}
export class InstallmentCycleChargedError extends BusinessConflictError {
    constructor(
        readonly reason: "CYCLE_CHARGED" | "CHARGED_FOR_CLOSING_CYCLE",
        message: string,
    ) {
        super(message);
    }
}
export class InstallmentRescheduleError extends BusinessConflictError {}
export const INSTALLMENT_EDIT_CONFLICT_REASONS = [
    "advances_exceed_total",
    "debts_exceed_total",
    "amount_below_collected",
] as const;
export type InstallmentEditConflictReason = (typeof INSTALLMENT_EDIT_CONFLICT_REASONS)[number];
export class InstallmentEditConflictError extends BusinessConflictError {
    constructor(
        readonly reason: InstallmentEditConflictReason,
        readonly detail: { minimumTotalInCents?: number; debtId?: string } = {},
    ) {
        super(reason);
    }
}
export class DisputeAlreadyResolvedError extends BusinessConflictError {}
export class UnauthenticatedError extends DomainError {}
export class ForbiddenError extends DomainError {
    constructor(
        message: string,
        readonly reason: "insufficient_role" | "not_owner_or_member" | "policy_rule" = "policy_rule",
        options?: ErrorOptions,
    ) {
        super(message, options);
    }
}
export class UnprocessableEntityError extends DomainError {}
export class DebtAmountRejectedError extends UnprocessableEntityError {}
export const ACCOUNT_REJECTION_REASONS = [
    "token_invalid_or_expired",
    "current_password_required",
    "current_password_incorrect",
    "code_required",
    "code_invalid_or_expired",
    "email_not_verified",
    "email_code_unavailable",
    "password_required_to_unlink",
    "mail_disabled",
    "email_unchanged",
] as const;
export type AccountRejectionReason = (typeof ACCOUNT_REJECTION_REASONS)[number];
export class AccountRejectedError extends UnprocessableEntityError {
    constructor(readonly reason: AccountRejectionReason) {
        super(reason);
    }

    get field(): "token" | "currentPassword" | "code" | "email" | "newEmail" {
        if (this.reason === "token_invalid_or_expired") return "token";
        if (this.reason === "email_not_verified" || this.reason === "mail_disabled") return "email";
        if (this.reason === "email_unchanged") return "newEmail";
        if (this.reason === "email_code_unavailable") return "code";
        return this.reason.startsWith("code_") ? "code" : "currentPassword";
    }
}

export class CollectionAccountRequiredError extends UnprocessableEntityError {}
export class CashLoanAccountTypeError extends UnprocessableEntityError {}
export const EXPENSE_REJECTION_REASONS = [
    "split_mismatch",
    "unknown_category",
    "not_a_member",
    "group_deleted",
    "unknown_shopping_list",
    "split_required",
    "share_below_minimum",
    "category_archived",
] as const;
export type ExpenseRejectionReason = (typeof EXPENSE_REJECTION_REASONS)[number];
export class ExpenseRejectedError extends UnprocessableEntityError {
    constructor(
        readonly reason: ExpenseRejectionReason,
        readonly field: string,
        message: string = reason,
    ) {
        super(message);
    }
}

// Un campo concreto de la petición es ambiguo o falta: se responde 400 con `details` por campo.
export class FieldValidationError extends DomainValidationError {
    constructor(
        readonly field: string,
        message: string,
    ) {
        super(message);
    }
}

export class TooManyAttemptsError extends DomainError {
    constructor(readonly retryAfterSeconds: number) {
        super("too many attempts");
    }
}

// No hereda de TooManyAttemptsError para no responder con su código.
export class WriteQuotaExceededError extends DomainError {
    constructor(
        readonly retryAfterSeconds: number,
        readonly limit: number,
    ) {
        super("write quota exceeded");
    }
}

export class PersistenceError extends DomainError {}
export class UniqueConstraintViolationError extends PersistenceError {}
export class PersistenceUnavailableError extends PersistenceError {}
export class ForeignKeyViolationError extends PersistenceError {}
export class DataIntegrityError extends PersistenceError {}
export class SerializationFailureError extends PersistenceError {}
export class TransactionRetriesExhaustedError extends SerializationFailureError {
    constructor(
        readonly attempts: number,
        readonly sqlState: string | undefined,
    ) {
        super("transaction conflict");
    }
}

export type ComputeUnavailableReason = "saturated" | "closed" | "crashed" | "unknown-task";

const UNAVAILABLE_MESSAGES: Record<ComputeUnavailableReason, string> = {
    saturated: "compute pool is saturated",
    closed: "compute pool is closed",
    crashed: "compute worker terminated unexpectedly",
    "unknown-task": "unknown compute task",
};

// Los mensajes son fijos: el detalle del hilo (pila, rutas, payload) solo viaja en `cause`.
export class ComputeError extends DomainError {}
export class ComputeTaskError extends ComputeError {
    constructor(options?: ErrorOptions) {
        super("compute task failed", options);
    }
}
export class ComputeTimeoutError extends ComputeError {
    constructor(options?: ErrorOptions) {
        super("compute task timed out", options);
    }
}
export class ComputeUnavailableError extends ComputeError {
    constructor(
        readonly reason: ComputeUnavailableReason,
        options?: ErrorOptions,
    ) {
        super(UNAVAILABLE_MESSAGES[reason], options);
    }
}
