import { test } from "node:test";
import assert from "node:assert/strict";
import { AddMemberToGroup } from "../src/application/use-cases/add-member-to-group.js";
import type { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole } from "../src/domain/enums.js";
import type {
    GroupMembershipSummary,
    IGroupMembershipRepository,
} from "../src/domain/repositories/group-membership-repository.js";

class MemoryMemberships implements IGroupMembershipRepository {
    readonly items: GroupMembership[] = [];

    find(groupId: string, userId: string): Promise<GroupMembership | null> {
        return Promise.resolve(this.items.find((m) => m.groupId === groupId && m.userId === userId) ?? null);
    }

    findActive(groupId: string, userId: string): Promise<GroupMembership | null> {
        return this.find(groupId, userId);
    }

    findByGroup(groupId: string): Promise<GroupMembership[]> {
        return Promise.resolve(this.items.filter((m) => m.groupId === groupId));
    }

    findByUser(userId: string): Promise<GroupMembership[]> {
        return Promise.resolve(this.items.filter((m) => m.userId === userId));
    }

    summarizeByGroups(): Promise<Map<string, GroupMembershipSummary>> {
        return Promise.resolve(new Map<string, GroupMembershipSummary>());
    }

    save(membership: GroupMembership): Promise<void> {
        this.items.push(membership);
        return Promise.resolve();
    }

    insert(membership: GroupMembership): Promise<void> {
        return this.save(membership);
    }

    remove(): Promise<void> {
        return Promise.resolve();
    }
}

void test("GroupRole representa los tres roles del plan", () => {
    assert.deepEqual(Object.values(GroupRole), ["GROUP_ADMIN", "MEMBER", "READER"]);
});

void test("una membresía READER se guarda con ese rol y no es administradora", async () => {
    const memberships = new MemoryMemberships();
    const membership = await new AddMemberToGroup(memberships).execute({
        groupId: "g1",
        userId: "u1",
        role: GroupRole.READER,
    });
    assert.equal(membership.role, GroupRole.READER);
    assert.equal(membership.isAdmin(), false);
    assert.equal(memberships.items[0]?.role, GroupRole.READER);
});
