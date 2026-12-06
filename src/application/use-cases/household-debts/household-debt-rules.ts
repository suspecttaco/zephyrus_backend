import { BusinessConflictError, UnprocessableEntityError } from "../../../domain/errors.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";

export const MAX_OPEN_DEBTS_PER_GROUP = 200;
export const MAX_OPEN_DEBTS_PER_CREDITOR = 100;
export const MAX_COLLECTIONS_PER_DEBT = 100;

// Con el hogar bloqueado: nadie más puede abrir una deuda entre el conteo y el guardado.
export async function assertOpenCapacity(
    debts: Pick<IHouseholdDebtRepository, "countOpenByGroup" | "countOpenByCreditor">,
    groupId: string,
    creditorUserId: string,
): Promise<void> {
    if ((await debts.countOpenByGroup(groupId)) >= MAX_OPEN_DEBTS_PER_GROUP) {
        throw new BusinessConflictError("open debt limit reached for the household");
    }
    if ((await debts.countOpenByCreditor(groupId, creditorUserId)) >= MAX_OPEN_DEBTS_PER_CREDITOR) {
        throw new BusinessConflictError("open debt limit reached for the creditor");
    }
}

export function assertSafeTotal(total: number): number {
    if (!Number.isSafeInteger(total)) throw new UnprocessableEntityError("amount is too large");
    return total;
}
