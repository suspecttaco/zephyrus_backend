import type { GroupMembership } from "../../../domain/entities/group-membership.js";
import type { User } from "../../../domain/entities/user.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";

export interface MemberView {
    membership: GroupMembership;
    user: User;
}

export async function viewMembers(
    users: IUserRepository,
    memberships: readonly GroupMembership[],
): Promise<MemberView[]> {
    const found = await users.findByIds(memberships.map((membership) => membership.userId));
    const byId = new Map(found.map((user) => [user.id, user]));
    return memberships.map((membership) => {
        const user = byId.get(membership.userId);
        // Invariante: no se puede borrar un usuario con pertenencias; omitirlo descuadraría memberCount.
        if (!user) throw new Error("group member without a user");
        return { membership, user };
    });
}
