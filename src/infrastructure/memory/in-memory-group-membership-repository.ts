import type { GroupMembership } from "../../domain/entities/group-membership.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    GroupMembershipSummary,
    IGroupMembershipRepository,
} from "../../domain/repositories/group-membership-repository.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

function keyOf(groupId: string, userId: string): string {
    return `${groupId}:${userId}`;
}

export class InMemoryGroupMembershipRepository implements IGroupMembershipRepository, SnapshotCapable {
    private readonly store = new MemoryStore<GroupMembership>();

    constructor(private readonly users?: Pick<IUserRepository, "findById">) {}

    async findActive(groupId: string, userId: string): Promise<GroupMembership | null> {
        const membership = await this.find(groupId, userId);
        if (!membership) return null;
        return (await this.users?.findById(userId.toLowerCase()))?.isDeleted() ? null : membership;
    }

    find(groupId: string, userId: string): Promise<GroupMembership | null> {
        return Promise.resolve(this.store.get(keyOf(groupId, userId)) ?? null);
    }

    findByGroup(groupId: string): Promise<GroupMembership[]> {
        return Promise.resolve(this.store.values().filter((membership) => membership.groupId === groupId));
    }

    findByUser(userId: string): Promise<GroupMembership[]> {
        return Promise.resolve(this.store.values().filter((membership) => membership.userId === userId));
    }

    summarizeByGroups(groupIds: readonly string[], userId: string): Promise<Map<string, GroupMembershipSummary>> {
        const wanted = new Set(groupIds);
        const summaries = new Map<string, GroupMembershipSummary>();
        for (const membership of this.store.values()) {
            if (!wanted.has(membership.groupId)) continue;
            const summary = summaries.get(membership.groupId) ?? { memberCount: 0, myRole: null };
            summaries.set(membership.groupId, {
                memberCount: summary.memberCount + 1,
                myRole: membership.userId === userId ? membership.role : summary.myRole,
            });
        }
        return Promise.resolve(summaries);
    }

    save(membership: GroupMembership): Promise<void> {
        this.store.set(keyOf(membership.groupId, membership.userId), membership);
        return Promise.resolve();
    }

    insert(membership: GroupMembership): Promise<void> {
        const key = keyOf(membership.groupId, membership.userId);
        if (this.store.get(key)) {
            return Promise.reject(new UniqueConstraintViolationError("group membership already exists"));
        }
        this.store.set(key, membership);
        return Promise.resolve();
    }

    remove(groupId: string, userId: string): Promise<void> {
        this.store.remove(keyOf(groupId, userId));
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
