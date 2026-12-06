import { Group } from "../../domain/entities/group.js";
import type { GroupListQuery, GroupSortField, IGroupRepository } from "../../domain/repositories/group-repository.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type { InMemoryGroupMembershipRepository } from "./in-memory-group-membership-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<GroupSortField, (group: Group) => string | number>> = {
    id: (group) => group.id,
    name: (group) => group.name,
    createdAt: (group) => group.createdAt.getTime(),
    updatedAt: (group) => group.updatedAt.getTime(),
};

function copy(group: Group, deletedAt: Date | null = group.deletedAt): Group {
    return Group.restore({
        id: group.id,
        name: group.name,
        description: group.description,
        createdBy: group.createdBy,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
        deletedAt,
    });
}

export class InMemoryGroupRepository implements IGroupRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Group>();

    constructor(private readonly memberships: InMemoryGroupMembershipRepository) {}

    findById(id: string, options: ReadOptions = {}): Promise<Group | null> {
        const group = this.store.get(id);
        const visible = group && (options.includeDeleted === true || !group.isDeleted());
        return Promise.resolve(visible ? copy(group) : null);
    }

    async findByUser(userId: string): Promise<Group[]> {
        const groupIds = new Set((await this.memberships.findByUser(userId)).map((membership) => membership.groupId));
        return this.store
            .values()
            .filter((group) => groupIds.has(group.id) && !group.isDeleted())
            .map((group) => copy(group));
    }

    list(query: GroupListQuery): Promise<Page<Group>> {
        const matching = this.store
            .values()
            .filter(
                (group) =>
                    (query.includeDeleted === true || !group.isDeleted()) &&
                    (query.createdBy === undefined || group.createdBy === query.createdBy),
            );
        return Promise.resolve(this.pageOf(matching, query));
    }

    async listByMember(userId: string, query: GroupListQuery): Promise<Page<Group>> {
        const groupIds = new Set((await this.memberships.findByUser(userId)).map((membership) => membership.groupId));
        const matching = this.store
            .values()
            .filter(
                (group) =>
                    groupIds.has(group.id) &&
                    (query.includeDeleted === true || !group.isDeleted()) &&
                    (query.createdBy === undefined || group.createdBy === query.createdBy),
            );
        return this.pageOf(matching, query);
    }

    // La exclusión la da MemoryUnitOfWork.
    lockForUpdate(): Promise<void> {
        return Promise.resolve();
    }

    save(group: Group): Promise<void> {
        const stored = this.store.get(group.id);
        this.store.set(group.id, copy(group, stored ? stored.deletedAt : group.deletedAt));
        return Promise.resolve();
    }

    softDelete(id: string, at: Date): Promise<boolean> {
        return attempt(() => {
            const stored = this.store.get(id);
            if (!stored || stored.isDeleted()) return false;
            const next = copy(stored);
            next.markDeleted(at);
            this.store.set(id, next);
            return true;
        });
    }

    private pageOf(groups: readonly Group[], query: GroupListQuery): Page<Group> {
        const sorted = sortedBy(groups, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "asc");
        const page = paginate(sorted, query);
        return { items: page.items.map((group) => copy(group)), total: page.total };
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
