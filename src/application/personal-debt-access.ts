import type { PersonalDebt } from "../domain/entities/personal-debt.js";
import { NotFoundError } from "../domain/errors.js";
import type { IPersonalDebtRepository } from "../domain/repositories/personal-debt-repository.js";

// Una deuda ajena y una inexistente son indistinguibles, también para el administrador global.
export async function requireOwnedDebt(
    debts: Pick<IPersonalDebtRepository, "findById">,
    debtId: string,
    creditorUserId: string,
): Promise<PersonalDebt> {
    const debt = await debts.findById(debtId);
    if (debt?.creditorUserId !== creditorUserId.toLowerCase()) {
        throw new NotFoundError("debt not found");
    }
    return debt;
}
