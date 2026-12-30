export const DomainAggregate = {
    EXPENSE: "expense",
    PARTICIPATION: "participation",
    SETTLEMENT: "settlement",
    ACCOUNT: "account",
    MOVEMENT: "movement",
    INSTALLMENT_PURCHASE: "installment_purchase",
    USER: "user",
    LOAN: "loan",
    INVESTMENT: "investment",
    SHOPPING_LIST: "shopping_list",
    CONTACT: "contact",
    PERSONAL_DEBT: "personal_debt",
    HOUSEHOLD_DEBT: "household_debt",
    RECURRING_PAYMENT: "recurring_payment",
    USER_PREFERENCES: "user_preferences",
} as const;

export type DomainAggregate = (typeof DomainAggregate)[keyof typeof DomainAggregate];

export const DomainEventType = {
    EXPENSE_CREATED: "expense.created",
    EXPENSE_UPDATED: "expense.updated",
    EXPENSE_DELETED: "expense.deleted",
    PARTICIPATION_CREATED: "participation.created",
    PARTICIPATION_UPDATED: "participation.updated",
    PARTICIPATION_DELETED: "participation.deleted",
    SETTLEMENT_CREATED: "settlement.created",
    SETTLEMENT_UPDATED: "settlement.updated",
    SETTLEMENT_DELETED: "settlement.deleted",
    SETTLEMENT_STATUS_CHANGED: "settlement.status_changed",
    SETTLEMENT_SETTLED: "settlement.settled",
    ACCOUNT_CREATED: "account.created",
    ACCOUNT_UPDATED: "account.updated",
    ACCOUNT_DELETED: "account.deleted",
    MOVEMENT_CREATED: "movement.created",
    MOVEMENT_UPDATED: "movement.updated",
    MOVEMENT_DELETED: "movement.deleted",
    INSTALLMENT_PURCHASE_CREATED: "installment_purchase.created",
    INSTALLMENT_PURCHASE_PAID: "installment_purchase.paid",
    INSTALLMENT_PURCHASE_ADVANCED: "installment_purchase.advanced",
    INSTALLMENT_PURCHASE_CANCELLED: "installment_purchase.cancelled",
    USER_ROLE_CHANGED: "user.role_changed",
    LOAN_REGISTERED: "loan.registered",
    LOAN_PAYMENT_REGISTERED: "loan.payment_registered",
    LOAN_LIQUIDATED: "loan.liquidated",
    INVESTMENT_CREATED: "investment.created",
    INVESTMENT_CONTRIBUTION_REGISTERED: "investment.contribution_registered",
    INVESTMENT_RETURN_REGISTERED: "investment.return_registered",
    SHOPPING_LIST_CREATED: "shopping_list.created",
    SHOPPING_LIST_ITEM_ADDED: "shopping_list.item_added",
    SHOPPING_LIST_ITEM_PURCHASED: "shopping_list.item_purchased",
    INSTALLMENT_PURCHASE_CHARGED: "installment_purchase.charged",
    CONTACT_CREATED: "contact.created",
    CONTACT_UPDATED: "contact.updated",
    CONTACT_ARCHIVED: "contact.archived",
    CONTACT_RESTORED: "contact.restored",
    CONTACT_DELETED: "contact.deleted",
    PERSONAL_DEBT_CREATED: "personal_debt.created",
    PERSONAL_DEBT_COLLECTED: "personal_debt.collected",
    PERSONAL_DEBT_SETTLED: "personal_debt.settled",
    PERSONAL_DEBT_CANCELLED: "personal_debt.cancelled",
    PERSONAL_DEBT_INSTALLMENTS_SYNCED: "personal_debt.installments_synced",
    PERSONAL_DEBT_DUE_DATE_CHANGED: "personal_debt.due_date_changed",
    HOUSEHOLD_DEBT_CREATED: "household_debt.created",
    HOUSEHOLD_DEBT_COLLECTED: "household_debt.collected",
    HOUSEHOLD_DEBT_SETTLED: "household_debt.settled",
    HOUSEHOLD_DEBT_CANCELLED: "household_debt.cancelled",
    HOUSEHOLD_DEBT_DISPUTED: "household_debt.disputed",
    HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN: "household_debt.dispute_withdrawn",
    HOUSEHOLD_DEBT_DISPUTE_RESOLVED: "household_debt.dispute_resolved",
    HOUSEHOLD_DEBT_DUE_DATE_CHANGED: "household_debt.due_date_changed",
    RECURRING_PAYMENT_CREATED: "recurring_payment.created",
    RECURRING_PAYMENT_UPDATED: "recurring_payment.updated",
    RECURRING_PAYMENT_DELETED: "recurring_payment.deleted",
    USER_PREFERENCES_UPDATED: "user_preferences.updated",
    INSTALLMENT_PURCHASE_RESCHEDULED: "installment_purchase.rescheduled",
    USER_SUPPORT_PASSWORD_LINK_REQUESTED: "user.support_password_link_requested",
    USER_SUPPORT_PASSWORD_LINK_FAILED: "user.support_password_link_failed",
    USER_SUPPORT_EMAIL_CHANGE_REQUESTED: "user.support_email_change_requested",
    USER_SUPPORT_EMAIL_CHANGE_CONFIRMED: "user.support_email_change_confirmed",
    USER_SUPPORT_EMAIL_CHANGE_CANCELLED: "user.support_email_change_cancelled",
    USER_SUPPORT_EMAIL_CHANGE_APPLIED: "user.support_email_change_applied",
    USER_SUPPORT_EMAIL_CHANGE_FAILED: "user.support_email_change_failed",
    INSTALLMENT_PURCHASE_UPDATED: "installment_purchase.updated",
} as const;

export type DomainEventType = (typeof DomainEventType)[keyof typeof DomainEventType];

const AGGREGATES: readonly string[] = Object.values(DomainAggregate);

export function isDomainEventType(value: unknown): value is DomainEventType {
    return typeof value === "string" && (Object.values(DomainEventType) as string[]).includes(value);
}

export function aggregateOf(type: DomainEventType): DomainAggregate {
    const prefix = type.slice(0, type.indexOf("."));
    if (!AGGREGATES.includes(prefix)) throw new Error(`event type ${type} has no aggregate`);
    return prefix as DomainAggregate;
}
