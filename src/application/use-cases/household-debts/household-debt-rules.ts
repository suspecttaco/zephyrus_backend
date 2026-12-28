import { UnprocessableEntityError } from "../../../domain/errors.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export const MAX_OPEN_DEBTS_PER_GROUP = DEFAULT_RESOURCE_LIMITS.household_debts;
export const MAX_OPEN_DEBTS_PER_CREDITOR = DEFAULT_RESOURCE_LIMITS.household_debts_per_creditor;
export const MAX_COLLECTIONS_PER_DEBT = DEFAULT_RESOURCE_LIMITS.household_debt_collections;

// Con el hogar bloqueado: nadie más puede abrir una deuda entre el conteo y el guardado.
export async function assertOpenCapacity(
    debts: Pick<IHouseholdDebtRepository, "countOpenByGroup" | "countOpenByCreditor">,
    groupId: string,
    creditorUserId: string,
    limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
): Promise<void> {
    assertWithinLimit("household_debts", await debts.countOpenByGroup(groupId), limits);
    const ofCreditor = await debts.countOpenByCreditor(groupId, creditorUserId);
    assertWithinLimit("household_debts_per_creditor", ofCreditor, limits);
}

export function assertSafeTotal(total: number): number {
    if (!Number.isSafeInteger(total)) throw new UnprocessableEntityError("amount is too large");
    return total;
}
