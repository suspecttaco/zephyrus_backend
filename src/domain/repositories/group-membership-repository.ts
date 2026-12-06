import type { GroupMembership } from "../entities/group-membership.js";

export interface IGroupMembershipRepository {
    find(groupId: string, userId: string): Promise<GroupMembership | null>;
    findByGroup(groupId: string): Promise<GroupMembership[]>;
    findByUser(userId: string): Promise<GroupMembership[]>;
    save(membership: GroupMembership): Promise<void>;
    // A diferencia de save no sobrescribe: una pertenencia existente es UniqueConstraintViolationError.
    insert(membership: GroupMembership): Promise<void>;
    remove(groupId: string, userId: string): Promise<void>;
}
