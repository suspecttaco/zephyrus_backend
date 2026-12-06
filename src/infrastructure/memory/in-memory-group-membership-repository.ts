import type { GroupMembership } from "../../domain/entities/group-membership.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { IGroupMembershipRepository } from "../../domain/repositories/group-membership-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

function keyOf(groupId: string, userId: string): string {
    return `${groupId}:${userId}`;
}

export class InMemoryGroupMembershipRepository implements IGroupMembershipRepository, SnapshotCapable {
    private readonly store = new MemoryStore<GroupMembership>();

    find(groupId: string, userId: string): Promise<GroupMembership | null> {
        return Promise.resolve(this.store.get(keyOf(groupId, userId)) ?? null);
    }

    findByGroup(groupId: string): Promise<GroupMembership[]> {
        return Promise.resolve(this.store.values().filter((membership) => membership.groupId === groupId));
    }

    findByUser(userId: string): Promise<GroupMembership[]> {
        return Promise.resolve(this.store.values().filter((membership) => membership.userId === userId));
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
