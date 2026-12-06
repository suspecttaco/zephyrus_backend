import type { Investment } from "../../../domain/entities/investment.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { Permission } from "../../../domain/permissions.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInvestmentRepository } from "../../../domain/repositories/investment-repository.js";
import { authorizeResource } from "../../guards/authorize-in-group.js";
import type { GroupAccessRepositories } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface InvestmentAccessRepositories extends GroupAccessRepositories {
    groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
    investments: IInvestmentRepository;
}

// Las inversiones no se borran: el envoltorio solo adapta el recurso a la guardia común.
export function authorizeInvestment(
    repositories: InvestmentAccessRepositories,
    context: AuthenticatedContext,
    investmentId: string,
    permission: Permission,
) {
    return authorizeResource({
        context,
        resourceId: investmentId,
        find: async (id) => {
            const investment = await repositories.investments.findById(id);
            return investment ? { groupId: investment.groupId, isDeleted: () => false, investment } : null;
        },
        permission: () => permission,
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
}

// La lectura de authorizeInvestment no bloquea: los totales que deciden son los vigentes tras tomar el hogar.
export async function reloadInvestmentLocked(
    repositories: InvestmentAccessRepositories,
    seen: Investment,
): Promise<Investment> {
    await repositories.groups.lockForUpdate(seen.groupId);
    const current = await repositories.investments.findById(seen.id);
    if (!current) throw new NotFoundError("resource not found");
    return current;
}
