import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { UserRole } from "../../../domain/enums.js";
import { ForbiddenError, NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission, can } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { GroupAccess, GroupAccessRepositories } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export type HouseholdDebtRole = "creditor" | "debtor" | "manager";

export interface HouseholdDebtAccessRepositories extends GroupAccessRepositories {
    groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
    memberships: Pick<IGroupMembershipRepository, "find" | "findActive" | "findByUser">;
    debts: IHouseholdDebtRepository;
}

export interface DebtAccess extends GroupAccess {
    debt: HouseholdDebt;
    debtRole: HouseholdDebtRole;
}

export function isManager(groupRole: UserRole): boolean {
    return can(groupRole, Permission.RESOURCE_MANAGE);
}

// Una parte que además es gestor conserva su rol de parte: nunca actúa como el otro lado de su propia deuda.
export function roleInDebt(
    debt: Pick<HouseholdDebt, "creditorUserId" | "debtorUserId">,
    userId: string,
    manager: boolean,
): HouseholdDebtRole | null {
    const user = userId.toLowerCase();
    if (debt.creditorUserId === user) return "creditor";
    if (debt.debtorUserId === user) return "debtor";
    return manager ? "manager" : null;
}

export function canSee(
    debt: Pick<HouseholdDebt, "creditorUserId" | "debtorUserId">,
    userId: string,
    manager: boolean,
): boolean {
    return roleInDebt(debt, userId, manager) !== null;
}

// Un id inexistente, mal formado, de una deuda oculta o de otro hogar no puede distinguirse entre sí para quien pertenece
// a algún hogar (404); quien no pertenece a ninguno recibe 403. Así la respuesta depende del solicitante y nunca de si
// el id existe.
async function missingDebt(
    repositories: HouseholdDebtAccessRepositories,
    context: AuthenticatedContext,
): Promise<never> {
    if (context.role === UserRole.HOUSEHOLD_ADMIN) throw new NotFoundError("debt not found");
    if ((await repositories.memberships.findByUser(context.ownerUserId)).length > 0) {
        throw new NotFoundError("debt not found");
    }
    throw new ForbiddenError("forbidden", "not_owner_or_member");
}

export async function authorizeDebt(
    repositories: HouseholdDebtAccessRepositories,
    context: AuthenticatedContext,
    debtId: string,
    permission: Permission,
    lock = false,
): Promise<DebtAccess> {
    const id = debtId.toLowerCase();
    const seen = isUuid(id) ? await repositories.debts.findById(id) : null;
    if (!seen) return missingDebt(repositories, context);
    if (
        context.role !== UserRole.HOUSEHOLD_ADMIN &&
        !(await repositories.memberships.find(seen.groupId, context.ownerUserId))
    ) {
        return missingDebt(repositories, context);
    }
    // La visibilidad decide antes que el permiso de escritura: quien no ve la deuda no debe poder distinguir, por un 403
    // distinto, que existe.
    const access = await authorizeInGroup({
        context,
        groupId: seen.groupId,
        permission: Permission.RESOURCE_READ,
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
    const debt = lock ? await repositories.debts.findByIdForUpdate(seen.id) : seen;
    if (!debt) throw new NotFoundError("debt not found");
    const debtRole = roleInDebt(debt, context.ownerUserId, isManager(access.role));
    if (debtRole === null) throw new NotFoundError("debt not found");
    if (permission !== Permission.RESOURCE_READ) assertPermission(access.role, permission);
    return { ...access, debt, debtRole };
}

// Orden fijo hogar -> deuda: se autoriza sin bloquear (quien no ve la deuda nunca bloquea el hogar), se toma el hogar
// y se vuelve a decidir con la deuda y los roles ya vigentes bajo el bloqueo.
export async function authorizeDebtLocked(
    repositories: HouseholdDebtAccessRepositories,
    ledger: Pick<CrossBalanceLedger, "lock">,
    context: AuthenticatedContext,
    debtId: string,
    permission: Permission,
): Promise<DebtAccess> {
    const first = await authorizeDebt(repositories, context, debtId, permission);
    await repositories.groups.lockForUpdate(first.group.id);
    await ledger.lock(first.group.id);
    return authorizeDebt(repositories, context, debtId, permission, true);
}
