import type { Loan } from "../../../domain/entities/loan.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { Permission } from "../../../domain/permissions.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import { authorizeResource } from "../../guards/authorize-in-group.js";
import type { GroupAccessRepositories } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface LoanAccessRepositories extends GroupAccessRepositories {
    groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
    loans: ILoanRepository;
}

// Los préstamos no se borran: el envoltorio solo adapta el recurso a la guardia común.
export function authorizeLoan(
    repositories: LoanAccessRepositories,
    context: AuthenticatedContext,
    loanId: string,
    permission: (loan: Loan) => Permission,
) {
    return authorizeResource({
        context,
        resourceId: loanId,
        find: async (id) => {
            const loan = await repositories.loans.findById(id);
            return loan ? { groupId: loan.groupId, isDeleted: () => false, loan } : null;
        },
        permission: ({ loan }) => permission(loan),
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
}

// La lectura de authorizeLoan no bloquea: el saldo que decide es el vigente tras tomar el hogar.
export async function reloadLoanLocked(repositories: LoanAccessRepositories, seen: Loan): Promise<Loan> {
    await repositories.groups.lockForUpdate(seen.groupId);
    const current = await repositories.loans.findById(seen.id);
    if (!current) throw new NotFoundError("resource not found");
    return current;
}
