export enum AccountType {
    DEBIT = "DEBIT",
    CREDIT = "CREDIT",
    CASH = "CASH",
}

export enum MovementType {
    INCOME = "INCOME",
    EXPENSE = "EXPENSE",
    TRANSFER = "TRANSFER",
}

export enum UserRole {
    SYSTEM_ADMIN = "SYSTEM_ADMIN",
    MEMBER = "MEMBER",
    READER = "READER",
}

export enum GroupRole {
    GROUP_ADMIN = "GROUP_ADMIN",
    MEMBER = "MEMBER",
    READER = "READER",
}

export enum MovementCategory {
    GROCERIES = "GROCERIES",
    RENT = "RENT",
    TRANSPORT = "TRANSPORT",
    UTILITIES = "UTILITIES",
    ENTERTAINMENT = "ENTERTAINMENT",
    OTHER = "OTHER",
}

export enum LoanStatus {
    ACTIVE = "ACTIVE",
    PAID = "PAID",
}

export enum ShoppingListStatus {
    OPEN = "OPEN",
    PURCHASED = "PURCHASED",
    CANCELLED = "CANCELLED",
}

export enum InvestmentStatus {
    ACTIVE = "ACTIVE",
    LIQUIDATED = "LIQUIDATED",
}

export enum SettlementStatus {
    CALCULATED_PENDING = "CALCULATED_PENDING",
    NOTIFIED = "NOTIFIED",
    PAID_UNDER_REVIEW = "PAID_UNDER_REVIEW",
    VERIFIED_SETTLED = "VERIFIED_SETTLED",
    CANCELLED = "CANCELLED",
}

export enum NotificationType {
    SETTLEMENT_CREATED = "SETTLEMENT_CREATED",
    SETTLEMENT_NOTIFIED = "SETTLEMENT_NOTIFIED",
    SETTLEMENT_PAYMENT_DECLARED = "SETTLEMENT_PAYMENT_DECLARED",
    SETTLEMENT_PAYMENT_REJECTED = "SETTLEMENT_PAYMENT_REJECTED",
    SETTLEMENT_VERIFIED = "SETTLEMENT_VERIFIED",
    SETTLEMENT_CANCELLED = "SETTLEMENT_CANCELLED",
    CARD_CUTOFF_REMINDER = "CARD_CUTOFF_REMINDER",
    HOUSEHOLD_DEBT_CREATED = "HOUSEHOLD_DEBT_CREATED",
    HOUSEHOLD_DEBT_COLLECTED = "HOUSEHOLD_DEBT_COLLECTED",
    HOUSEHOLD_DEBT_DISPUTED = "HOUSEHOLD_DEBT_DISPUTED",
    HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN = "HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN",
    HOUSEHOLD_DEBT_DISPUTE_RESOLVED = "HOUSEHOLD_DEBT_DISPUTE_RESOLVED",
    HOUSEHOLD_DEBT_CANCELLED = "HOUSEHOLD_DEBT_CANCELLED",
    HOUSEHOLD_DEBT_SETTLED = "HOUSEHOLD_DEBT_SETTLED",
    CARD_PAYMENT_REMINDER = "CARD_PAYMENT_REMINDER",
    INSTALLMENT_CHARGE_REMINDER = "INSTALLMENT_CHARGE_REMINDER",
    RECURRING_PAYMENT_REMINDER = "RECURRING_PAYMENT_REMINDER",
    DEBT_PAYMENT_REMINDER = "DEBT_PAYMENT_REMINDER",
    DEBT_COLLECTION_REMINDER = "DEBT_COLLECTION_REMINDER",
    RELEASE_NOTE = "RELEASE_NOTE",
}

export type HouseholdDebtNotificationType = Extract<NotificationType, `HOUSEHOLD_DEBT_${string}`>;

// Recordatorios de próximos pagos; el de corte conserva su propio origen (cuenta y fecha de corte).
export type ReminderNotificationType =
    | NotificationType.CARD_PAYMENT_REMINDER
    | NotificationType.INSTALLMENT_CHARGE_REMINDER
    | NotificationType.RECURRING_PAYMENT_REMINDER
    | NotificationType.DEBT_PAYMENT_REMINDER
    | NotificationType.DEBT_COLLECTION_REMINDER;

export type SettlementNotificationType = Exclude<
    NotificationType,
    | NotificationType.CARD_CUTOFF_REMINDER
    | NotificationType.RELEASE_NOTE
    | HouseholdDebtNotificationType
    | ReminderNotificationType
>;

export enum PurchaseCycle {
    NEXT = "NEXT",
    CLOSING = "CLOSING",
}

export enum PersonalDebtStatus {
    ACTIVE = "ACTIVE",
    SETTLED = "SETTLED",
    CANCELLED = "CANCELLED",
}

export enum PersonalDebtOrigin {
    MOVEMENT = "MOVEMENT",
    INSTALLMENT_PURCHASE = "INSTALLMENT_PURCHASE",
    CASH_LOAN = "CASH_LOAN",
}

export enum PersonalDebtCancelReason {
    CREDITOR = "CREDITOR",
    PURCHASE_CANCELLED = "PURCHASE_CANCELLED",
}

export enum HouseholdDebtStatus {
    ACTIVE = "ACTIVE",
    DISPUTED = "DISPUTED",
    SETTLED = "SETTLED",
    CANCELLED = "CANCELLED",
}

export enum DisputeResolution {
    OPEN = "OPEN",
    WITHDRAWN = "WITHDRAWN",
    KEPT = "KEPT",
}

export enum FeedbackType {
    BUG = "BUG",
    IDEA = "IDEA",
    OTHER = "OTHER",
}

export enum FeedbackStatus {
    NEW = "NEW",
    READ = "READ",
    RESOLVED = "RESOLVED",
}

export enum RecurringFrequency {
    WEEKLY = "WEEKLY",
    MONTHLY = "MONTHLY",
    YEARLY = "YEARLY",
}

export enum ReleaseNoteStatus {
    DRAFT = "DRAFT",
    PUBLISHED = "PUBLISHED",
}
