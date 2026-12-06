import type { Group } from "../entities/group.js";
import type { Page, PageQuery, ReadOptions, SortQuery } from "./pagination.js";

export type GroupSortField = "id" | "name" | "createdAt" | "updatedAt";

export interface GroupListQuery extends PageQuery, SortQuery<GroupSortField> {
    createdBy?: string;
    includeDeleted?: boolean;
}

export interface IGroupRepository {
    findById(id: string, options?: ReadOptions): Promise<Group | null>;
    findByUser(userId: string): Promise<Group[]>;
    list(query: GroupListQuery): Promise<Page<Group>>;
    listByMember(userId: string, query: GroupListQuery): Promise<Page<Group>>;
    // Mismo mutex que ICrossBalanceRepository.lockGroup: la fila del hogar.
    lockForUpdate(id: string): Promise<void>;
    save(group: Group): Promise<void>;
    softDelete(id: string, at: Date): Promise<boolean>;
}
