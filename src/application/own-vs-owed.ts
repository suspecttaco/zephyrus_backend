import { AccountType } from "../domain/enums.js";
import type { Account } from "../domain/entities/account.js";
import { owedOfAccount, ownShareOf, type DebtIndex } from "../domain/own-vs-owed.js";

export interface OwnVsOwed {
    owedToMeInCents: number;
    ownShareInCents: number | null;
}

// La parte propia solo existe en crédito: en débito y efectivo no se mezcla el saldo con lo que otros deben.
export function ownVsOwedOf(
    account: Pick<Account, "id" | "type">,
    index: DebtIndex,
    totalDebtInCents: number,
): OwnVsOwed {
    const owedToMeInCents = owedOfAccount(index, account.id);
    return {
        owedToMeInCents,
        ownShareInCents: account.type === AccountType.CREDIT ? ownShareOf(totalDebtInCents, owedToMeInCents) : null,
    };
}
