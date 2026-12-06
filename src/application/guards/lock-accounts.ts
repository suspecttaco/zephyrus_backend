import type { Account } from "../../domain/entities/account.js";
import { NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";

// Devuelve copias ya bloqueadas con el saldo vigente: lo leído antes del bloqueo no debe escribirse nunca.
export async function lockAccounts(
    accounts: Pick<IAccountRepository, "findForUpdate">,
    ids: readonly (string | null | undefined)[],
    missingMessage = "account not found",
): Promise<Map<string, Account>> {
    const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string"))].sort();
    const locked = new Map((await accounts.findForUpdate(wanted)).map((account) => [account.id, account]));
    for (const id of wanted) {
        if (!locked.has(id)) throw new NotFoundError(missingMessage);
    }
    return locked;
}
