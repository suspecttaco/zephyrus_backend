import { LoanStatus } from "../../../domain/enums.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";

export interface MemberDependencyRepositories {
    expenses: IExpenseRepository;
    participations: IExpenseParticipationRepository;
    settlements: ISettlementRepository;
    loans: Pick<ILoanRepository, "search">;
    debts?: Pick<IHouseholdDebtRepository, "existsOpenForMember">;
}

// Qué retiene a un miembro en el hogar, o null si nada.
export async function memberDependency(
    repositories: MemberDependencyRepositories,
    groupId: string,
    userId: string,
): Promise<string | null> {
    const one = { page: 1, limit: 1 };
    const [paid, shared, owing, owed] = await Promise.all([
        repositories.expenses.search({ groupId, paidBy: userId, ...one }),
        repositories.participations.list({ groupId, userId, ...one }),
        repositories.settlements.search({ groupId, fromUserId: userId, ...one }),
        repositories.settlements.search({ groupId, toUserId: userId, ...one }),
    ]);
    if (paid.total + shared.total + owing.total + owed.total > 0) {
        return "the member still has expenses, participations or settlements";
    }
    // Solo cuentan los préstamos con saldo pendiente: los liquidados no retienen a nadie.
    const pending = await repositories.loans.search({
        groupId,
        partyUserId: userId,
        status: LoanStatus.ACTIVE,
        ...one,
    });
    if (pending.total > 0) return "the member still has pending loans";
    // Las deudas saldadas o anuladas no retienen a nadie, igual que los préstamos liquidados.
    if (await repositories.debts?.existsOpenForMember(groupId, userId)) {
        return "the member still has open household debts";
    }
    return null;
}

export async function assertNoMemberDependents(
    repositories: MemberDependencyRepositories,
    groupId: string,
    userId: string,
): Promise<void> {
    const dependency = await memberDependency(repositories, groupId, userId);
    if (dependency) throw new BusinessConflictError(dependency);
}
