import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { Permission } from "../../../domain/permissions.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import { authorizeResource, permissionForOwnership } from "../../guards/authorize-in-group.js";
import type { GroupAccessRepositories } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface SettlementAccessRepositories extends GroupAccessRepositories {
    groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
    settlements: ISettlementRepository;
}

// La lectura de authorizeSettlement no bloquea: el estado que decide es el vigente tras tomar el hogar.
export async function reloadSettlementLocked(
    repositories: SettlementAccessRepositories,
    seen: SettlementPayment,
): Promise<SettlementPayment> {
    await repositories.groups.lockForUpdate(seen.groupId);
    const current = await repositories.settlements.findById(seen.id);
    if (!current) throw new NotFoundError("resource not found");
    return current;
}

export function authorizeSettlement(
    repositories: SettlementAccessRepositories,
    context: AuthenticatedContext,
    settlementId: string,
    permission: (settlement: SettlementPayment) => Permission,
) {
    return authorizeResource({
        context,
        resourceId: settlementId,
        find: (id) => repositories.settlements.findById(id, { includeDeleted: true }),
        permission,
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
}

// El deudor es quien paga (fromUserId): él o un administrador del hogar pueden tocar la liquidación.
export function settlementPermissionFor(context: AuthenticatedContext): (settlement: SettlementPayment) => Permission {
    return (settlement) => permissionForOwnership(settlement.fromUserId === context.ownerUserId);
}
