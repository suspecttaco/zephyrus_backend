import type { PersonalDebt } from "./entities/personal-debt.js";
import { DomainValidationError } from "./errors.js";

export interface DebtIndex {
    byAccount: ReadonlyMap<string, readonly PersonalDebt[]>;
    byMovement: ReadonlyMap<string, readonly PersonalDebt[]>;
    byPurchase: ReadonlyMap<string, readonly PersonalDebt[]>;
}

export interface ChargeRef {
    movementId: string;
    amountInCents: number;
    installmentPurchaseId: string | null;
    installmentNumber: number | null;
}

function push(map: Map<string, PersonalDebt[]>, key: string, debt: PersonalDebt): void {
    const list = map.get(key);
    if (list === undefined) map.set(key, [debt]);
    else list.push(debt);
}

// Solo cuentan las ACTIVE: el puerto ya las filtra, pero el índice no depende de ello.
export function indexActiveDebts(debts: readonly PersonalDebt[]): DebtIndex {
    const byAccount = new Map<string, PersonalDebt[]>();
    const byMovement = new Map<string, PersonalDebt[]>();
    const byPurchase = new Map<string, PersonalDebt[]>();
    for (const debt of debts) {
        if (!debt.isActive) continue;
        push(byAccount, debt.creditorAccountId, debt);
        if (debt.movementId !== null) push(byMovement, debt.movementId, debt);
        if (debt.purchaseId !== null) push(byPurchase, debt.purchaseId, debt);
    }
    return { byAccount, byMovement, byPurchase };
}

function sum(values: readonly number[]): number {
    const total = values.reduce((acc, value) => acc + value, 0);
    if (!Number.isSafeInteger(total)) throw new DomainValidationError("summary totals exceed the safe integer range");
    return total;
}

export function owedOfAccount(index: DebtIndex, accountId: string): number {
    return sum((index.byAccount.get(accountId) ?? []).map((debt) => debt.remainingInCents));
}

export function ownShareOf(baseInCents: number, owedToMeInCents: number): number {
    return Math.max(0, baseInCents - owedToMeInCents);
}

export function owedOnInstallment(
    index: DebtIndex,
    purchaseId: string,
    installmentNumber: number,
    amountInCents: number,
): number {
    const pending = sum(
        (index.byPurchase.get(purchaseId) ?? []).map((debt) => debt.pendingOfInstallment(installmentNumber)),
    );
    return Math.min(pending, amountInCents);
}

export function owedOnCharge(index: DebtIndex, charge: ChargeRef): number {
    if (charge.installmentPurchaseId !== null && charge.installmentNumber !== null) {
        return owedOnInstallment(index, charge.installmentPurchaseId, charge.installmentNumber, charge.amountInCents);
    }
    const pending = sum((index.byMovement.get(charge.movementId) ?? []).map((debt) => debt.remainingInCents));
    return Math.min(pending, charge.amountInCents);
}
