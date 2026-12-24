import type { GroupMembership } from "../entities/group-membership.js";
import type { GroupRole } from "../enums.js";

export interface GroupMembershipSummary {
    memberCount: number;
    myRole: GroupRole | null;
}

export interface IGroupMembershipRepository {
    find(groupId: string, userId: string): Promise<GroupMembership | null>;
    // Como find, pero null si la cuenta está eliminada: sirve para admitir a alguien en algo nuevo.
    findActive(groupId: string, userId: string): Promise<GroupMembership | null>;
    findByGroup(groupId: string): Promise<GroupMembership[]>;
    findByUser(userId: string): Promise<GroupMembership[]>;
    // Un hogar sin miembros no aparece en el mapa.
    summarizeByGroups(groupIds: readonly string[], userId: string): Promise<Map<string, GroupMembershipSummary>>;
    save(membership: GroupMembership): Promise<void>;
    // A diferencia de save no sobrescribe: una pertenencia existente es UniqueConstraintViolationError.
    insert(membership: GroupMembership): Promise<void>;
    remove(groupId: string, userId: string): Promise<void>;
}
