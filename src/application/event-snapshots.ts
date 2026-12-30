import { civilToIso } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import type { Contact } from "../domain/entities/contact.js";
import type { HouseholdDebt } from "../domain/entities/household-debt.js";
import type { PersonalDebt } from "../domain/entities/personal-debt.js";
import type { JsonObject } from "../domain/entities/domain-event.js";
import type { ExpenseParticipation } from "../domain/entities/expense-participation.js";
import type { Expense } from "../domain/entities/expense.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import type { Investment } from "../domain/entities/investment.js";
import type { Loan } from "../domain/entities/loan.js";
import type { Movement } from "../domain/entities/movement.js";
import type { RecurringPayment } from "../domain/entities/recurring-payment.js";
import type { UserPreferences } from "../domain/entities/user-preferences.js";
import type { ShoppingList } from "../domain/entities/shopping-list.js";
import type { SettlementPayment } from "../domain/entities/settlement-payment.js";
import type { UserRole } from "../domain/enums.js";

// Lista blanca explícita campo a campo: un campo nuevo en la entidad no llega al registro de eventos por accidente.

const iso = (date: Date): string => date.toISOString();
const isoOrNull = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function expenseSnapshot(expense: Expense): JsonObject {
    return {
        id: expense.id,
        groupId: expense.groupId,
        paidBy: expense.paidBy,
        categoryId: expense.categoryId,
        shoppingListId: expense.shoppingListId,
        description: expense.description,
        notes: expense.notes,
        amountInCents: expense.amount.amountInCents,
        date: iso(expense.date),
        createdAt: iso(expense.createdAt),
        updatedAt: iso(expense.updatedAt),
        deletedAt: isoOrNull(expense.deletedAt),
    };
}

export function participationSnapshot(participation: ExpenseParticipation): JsonObject {
    return {
        id: participation.id,
        expenseId: participation.expenseId,
        userId: participation.userId,
        amountInCents: participation.amount.amountInCents,
        createdAt: iso(participation.createdAt),
        deletedAt: isoOrNull(participation.deletedAt),
    };
}

export function settlementSnapshot(settlement: SettlementPayment): JsonObject {
    return {
        id: settlement.id,
        groupId: settlement.groupId,
        fromUserId: settlement.fromUserId,
        toUserId: settlement.toUserId,
        amountInCents: settlement.amount.amountInCents,
        status: settlement.status,
        notes: settlement.notes,
        paidAt: isoOrNull(settlement.paidAt),
        verifiedAt: isoOrNull(settlement.verifiedAt),
        createdAt: iso(settlement.createdAt),
        updatedAt: iso(settlement.updatedAt),
        deletedAt: isoOrNull(settlement.deletedAt),
    };
}

export function loanSnapshot(loan: Loan): JsonObject {
    return {
        id: loan.id,
        groupId: loan.groupId,
        lenderId: loan.lenderId,
        borrowerId: loan.borrowerId,
        amountInCents: loan.loanedAmount.amountInCents,
        remainingInCents: loan.remainingBalance.amountInCents,
        description: loan.description,
        status: loan.currentStatus,
        date: iso(loan.date),
        createdBy: loan.createdBy,
        settledAt: isoOrNull(loan.settledAt),
        settledBy: loan.settledBy,
        createdAt: iso(loan.createdAt),
        updatedAt: iso(loan.updatedAt),
    };
}

export function investmentSnapshot(investment: Investment): JsonObject {
    return {
        id: investment.id,
        groupId: investment.groupId,
        name: investment.name,
        expectedReturn: investment.expectedReturn,
        status: investment.currentStatus,
        investedInCents: investment.investedAmount.amountInCents,
        totalReturnInCents: investment.totalReturn,
        date: iso(investment.date),
        createdBy: investment.createdBy,
        createdAt: iso(investment.createdAt),
        updatedAt: iso(investment.updatedAt),
    };
}

export function shoppingListSnapshot(list: ShoppingList): JsonObject {
    return {
        id: list.id,
        groupId: list.groupId,
        name: list.name,
        status: list.currentStatus,
        createdBy: list.createdBy,
        createdAt: iso(list.createdAt),
        updatedAt: iso(list.updatedAt),
    };
}

export function accountSnapshot(account: Account): JsonObject {
    return {
        id: account.id,
        userId: account.userId,
        name: account.name,
        type: account.type,
        balanceInCents: account.currentBalance.amountInCents,
        creditLimitInCents: account.creditLimit === null ? null : account.creditLimit.amountInCents,
        cutOffDay: account.cutOffDay,
        paymentDueDays: account.paymentDueDays,
        cutOffDayPurchaseCycle: account.cutOffDayPurchaseCycle,
        installmentReservedInCents: account.installmentReserved.amountInCents,
        createdAt: iso(account.createdAt),
    };
}

export function movementSnapshot(movement: Movement): JsonObject {
    return {
        id: movement.id,
        accountId: movement.accountId,
        destinationAccountId: movement.destinationAccountId,
        type: movement.type,
        amountInCents: movement.amount.amountInCents,
        category: movement.category,
        description: movement.description,
        date: iso(movement.date),
        createdAt: iso(movement.createdAt),
        installmentPurchaseId: movement.installmentPurchaseId,
        postedDate: movement.postedDate === null ? null : civilToIso(movement.postedDate),
        recurringPaymentId: movement.recurringPaymentId,
        occurrenceDate: movement.occurrenceDate === null ? null : civilToIso(movement.occurrenceDate),
    };
}

export function recurringPaymentSnapshot(payment: RecurringPayment): JsonObject {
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
    };
}

export function installmentPurchaseSnapshot(purchase: InstallmentPurchase): JsonObject {
    return {
        id: purchase.id,
        accountId: purchase.accountId,
        description: purchase.description,
        category: purchase.category,
        totalAmountInCents: purchase.totalAmount.amountInCents,
        totalInstallments: purchase.totalInstallments,
        paidInstallments: purchase.paidInstallments,
        advancedInstallments: purchase.advancedInstallments,
        partialPaidInCents: purchase.partialPaidInCents,
        monthlyPaymentInCents: purchase.monthlyPayment.amountInCents,
        active: purchase.isActive,
        chargeDay: purchase.chargeDay,
        nextChargeDate: purchase.nextChargeDate === null ? null : civilToIso(purchase.nextChargeDate),
        startDate: iso(purchase.startDate),
        createdAt: iso(purchase.createdAt),
        postedDate: purchase.postedDate === null ? null : civilToIso(purchase.postedDate),
    };
}

// Solo identidad y rol: el resto del usuario (correo, hash, nombre) no pertenece a un evento de rol.
export function userRoleSnapshot(user: { id: string; role: UserRole }): JsonObject {
    return { id: user.id, role: user.role };
}

export function movementEventPayload(movement: Movement): JsonObject {
    return {
        accountId: movement.accountId,
        type: movement.type,
        amountInCents: movement.amount.amountInCents,
        ...(movement.destinationAccountId === null ? {} : { destinationAccountId: movement.destinationAccountId }),
    };
}

// Sin correo a propósito: la bitácora rechaza cualquier clave con "email" y el registro es inmutable, así que el
// correo de un tercero no debe quedar en él (el contacto borrado tampoco dejaría rastro).
export function contactSnapshot(contact: Contact): JsonObject {
    return {
        id: contact.id,
        name: contact.name,
        archived: contact.isArchived,
    };
}

// Sin concepto ni nota: son texto libre del usuario sobre un tercero y el registro es inmutable.
export function personalDebtSnapshot(debt: PersonalDebt): JsonObject {
    return {
        id: debt.id,
        status: debt.status,
        origin: debt.origin,
        contactId: debt.contactId,
        accountId: debt.creditorAccountId,
        amountInCents: debt.amountInCents,
        collectedInCents: debt.collectedInCents,
        movementId: debt.movementId,
        installmentPurchaseId: debt.purchaseId,
        dueDate: debt.dueDate === null ? null : civilToIso(debt.dueDate),
    };
}

// Sin concepto, notas ni motivo de disputa: son texto libre sobre un tercero y el registro es inmutable.
export function householdDebtSnapshot(debt: HouseholdDebt): JsonObject {
    return {
        id: debt.id,
        groupId: debt.groupId,
        expenseId: debt.expenseId,
        creditorUserId: debt.creditorUserId,
        debtorUserId: debt.debtorUserId,
        status: debt.status,
        amountInCents: debt.amountInCents,
        collectedInCents: debt.collectedInCents,
        dueDate: debt.dueDate === null ? null : civilToIso(debt.dueDate),
        disputedAt: isoOrNull(debt.disputedAt),
        settledAt: isoOrNull(debt.settledAt),
        cancelledAt: isoOrNull(debt.cancelledAt),
        createdAt: iso(debt.createdAt),
        updatedAt: iso(debt.updatedAt),
    };
}

// Valores efectivos: auditar «de MXN a USD» no depende de si el valor anterior era explícito.
export function userPreferencesSnapshot(preferences: UserPreferences): JsonObject {
    return { userId: preferences.userId, ...preferences.effective() };
}
