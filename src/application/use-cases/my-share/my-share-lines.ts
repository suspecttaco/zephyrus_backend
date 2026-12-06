import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import type { Expense } from "../../../domain/entities/expense.js";
import type { HouseholdDebtCollection } from "../../../domain/entities/household-debt-collection.js";
import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import type { LoanPayment } from "../../../domain/entities/loan-payment.js";
import type { Loan } from "../../../domain/entities/loan.js";
import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import { HouseholdDebtStatus, SettlementStatus } from "../../../domain/enums.js";
import { expenseOrigin } from "../../../domain/my-share.js";
import type { MyShareDirection, MyShareLine } from "../../../domain/my-share.js";

export interface MyShareSnapshot {
    expenses: readonly Expense[];
    participations: ReadonlyMap<string, readonly ExpenseParticipation[]>;
    loans: readonly Loan[];
    loanPayments: readonly LoanPayment[];
    debts: readonly HouseholdDebt[];
    collections: readonly HouseholdDebtCollection[];
    settlements: readonly SettlementPayment[];
    shoppingListNames: ReadonlyMap<string, string>;
}

const opposite = (direction: MyShareDirection): MyShareDirection =>
    direction === "owed_to_me" ? "i_owe" : "owed_to_me";

type Base = Pick<MyShareLine, "status" | "categoryId" | "shoppingListId" | "shoppingListName">;
const NO_EXTRAS: Base = { status: null, categoryId: null, shoppingListId: null, shoppingListName: null };

function between(
    userId: string,
    creditorId: string,
    debtorId: string,
): { counterpartyUserId: string; direction: MyShareDirection } | null {
    if (creditorId === userId) return { counterpartyUserId: debtorId, direction: "owed_to_me" };
    if (debtorId === userId) return { counterpartyUserId: creditorId, direction: "i_owe" };
    return null;
}

function expenseLines(snapshot: MyShareSnapshot, userId: string): MyShareLine[] {
    const lines: MyShareLine[] = [];
    for (const expense of snapshot.expenses) {
        if (expense.isDeleted()) continue;
        const owedByUser = new Map<string, number>();
        for (const share of snapshot.participations.get(expense.id) ?? []) {
            if (share.isDeleted() || share.userId === expense.paidBy) continue;
            owedByUser.set(share.userId, (owedByUser.get(share.userId) ?? 0) + share.amount.amountInCents);
        }
        const origin = expenseOrigin(expense);
        const listName =
            expense.shoppingListId === null ? undefined : snapshot.shoppingListNames.get(expense.shoppingListId);
        const common = {
            type: "expense" as const,
            origin,
            refId: expense.id,
            description: expense.description,
            date: expense.date,
            status: null,
            categoryId: expense.categoryId,
            shoppingListId: origin === "SHOPPING_LIST" ? expense.shoppingListId : null,
            shoppingListName: origin === "SHOPPING_LIST" ? (listName ?? null) : null,
        };
        if (expense.paidBy === userId) {
            for (const [counterpartyUserId, amountInCents] of owedByUser) {
                if (amountInCents > 0) {
                    lines.push({ ...common, counterpartyUserId, direction: "owed_to_me", amountInCents });
                }
            }
        } else {
            const amountInCents = owedByUser.get(userId) ?? 0;
            if (amountInCents > 0) {
                lines.push({ ...common, counterpartyUserId: expense.paidBy, direction: "i_owe", amountInCents });
            }
        }
    }
    return lines;
}

function debtLines(snapshot: MyShareSnapshot, userId: string): MyShareLine[] {
    const lines: MyShareLine[] = [];
    const live = new Map<string, HouseholdDebt>();
    // Una deuda anulada nunca tuvo cobros (no se puede anular con cobros) y devolvió al libro todo lo que sumó: efecto cero.
    for (const debt of snapshot.debts) {
        if (debt.status !== HouseholdDebtStatus.CANCELLED) live.set(debt.id, debt);
    }
    for (const debt of live.values()) {
        const side = between(userId, debt.creditorUserId, debt.debtorUserId);
        if (side === null) continue;
        lines.push({
            ...NO_EXTRAS,
            ...side,
            type: "household_debt",
            origin: "HOUSEHOLD_DEBT",
            refId: debt.id,
            amountInCents: debt.amountInCents,
            description: debt.concept,
            date: debt.createdAt,
            status: debt.status,
        });
    }
    for (const collection of snapshot.collections) {
        const debt = live.get(collection.debtId);
        if (debt === undefined) continue;
        const side = between(userId, debt.creditorUserId, debt.debtorUserId);
        if (side === null) continue;
        lines.push({
            ...NO_EXTRAS,
            counterpartyUserId: side.counterpartyUserId,
            direction: opposite(side.direction),
            type: "household_debt_collection",
            origin: "PAYMENT",
            refId: collection.id,
            amountInCents: collection.amountInCents,
            description: debt.concept,
            date: collection.createdAt,
        });
    }
    return lines;
}

function loanLines(snapshot: MyShareSnapshot, userId: string): MyShareLine[] {
    const lines: MyShareLine[] = [];
    const involved = new Map<string, Loan>();
    for (const loan of snapshot.loans) {
        const side = between(userId, loan.lenderId, loan.borrowerId);
        if (side === null) continue;
        involved.set(loan.id, loan);
        lines.push({
            ...NO_EXTRAS,
            ...side,
            type: "loan",
            origin: "LOAN",
            refId: loan.id,
            amountInCents: loan.loanedAmount.amountInCents,
            description: loan.description,
            date: loan.date,
            status: loan.currentStatus,
        });
    }
    for (const payment of snapshot.loanPayments) {
        const loan = involved.get(payment.loanId);
        if (loan === undefined) continue;
        const side = between(userId, loan.lenderId, loan.borrowerId);
        if (side === null) continue;
        lines.push({
            ...NO_EXTRAS,
            counterpartyUserId: side.counterpartyUserId,
            direction: opposite(side.direction),
            type: "loan_payment",
            origin: "PAYMENT",
            refId: payment.id,
            amountInCents: payment.amount.amountInCents,
            description: loan.description,
            date: payment.createdAt,
        });
    }
    return lines;
}

// El que paga reduce lo que debe y el que cobra reduce lo que le deben: mismo criterio que abonos y cobros.
function settlementLines(snapshot: MyShareSnapshot, userId: string): MyShareLine[] {
    const lines: MyShareLine[] = [];
    for (const settlement of snapshot.settlements) {
        if (settlement.deletedAt !== null || settlement.status !== SettlementStatus.VERIFIED_SETTLED) continue;
        const side = between(userId, settlement.toUserId, settlement.fromUserId);
        if (side === null) continue;
        lines.push({
            ...NO_EXTRAS,
            counterpartyUserId: side.counterpartyUserId,
            direction: opposite(side.direction),
            type: "settlement",
            origin: "PAYMENT",
            refId: settlement.id,
            amountInCents: settlement.amount.amountInCents,
            description: settlement.notes ?? "",
            date: settlement.verifiedAt ?? settlement.paidAt ?? settlement.createdAt,
        });
    }
    return lines;
}

// Toda fuente se descarta si el solicitante no interviene: asi una deuda ajena no deja huella en su vista.
export function buildLines(snapshot: MyShareSnapshot, userId: string): MyShareLine[] {
    return [
        ...expenseLines(snapshot, userId),
        ...debtLines(snapshot, userId),
        ...loanLines(snapshot, userId),
        ...settlementLines(snapshot, userId),
    ];
}
