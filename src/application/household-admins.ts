import { UserRole } from "../domain/enums.js";
import type { IGroupMembershipRepository } from "../domain/repositories/group-membership-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";

export interface HouseholdAdminSources {
    memberships: Pick<IGroupMembershipRepository, "findByGroup">;
    users: Pick<IUserRepository, "findByIds">;
}

// Un administrador de hogar con la cuenta eliminada o de rol global Lector no puede gestionarlo.
export async function effectiveHouseholdAdminIds(sources: HouseholdAdminSources, groupId: string): Promise<string[]> {
    const admins = (await sources.memberships.findByGroup(groupId)).filter((member) => member.isAdmin());
    const users = await sources.users.findByIds(admins.map((member) => member.userId));
    return users.filter((user) => !user.isDeleted() && user.role !== UserRole.READER).map((user) => user.id);
}

// Un administrador sin efecto solo cuenta cuando es el único GROUP_ADMIN: el hogar no puede quedarse sin ninguno.
export async function isLastHouseholdAdmin(
    sources: HouseholdAdminSources,
    groupId: string,
    userId: string,
): Promise<boolean> {
    const admins = (await sources.memberships.findByGroup(groupId)).filter((member) => member.isAdmin());
    if (!admins.some((member) => member.userId === userId)) return false;
    if (admins.length === 1) return true;
    const effective = await effectiveHouseholdAdminIds(sources, groupId);
    return effective.length === 1 && effective[0] === userId;
}
