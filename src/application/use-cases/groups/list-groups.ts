import type { Group } from "../../../domain/entities/group.js";
import { UserRole } from "../../../domain/enums.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { GroupSortField, IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListGroups {
    constructor(private readonly groups: IGroupRepository) {}

    async execute(input: {
        context: AuthenticatedContext;
        query: PageQuery & SortQuery<GroupSortField>;
    }): Promise<Page<Group>> {
        const { context, query } = input;
        assertPermission(context.role, Permission.RESOURCE_READ);
        if (context.role === UserRole.HOUSEHOLD_ADMIN) return this.groups.list(query);
        return this.groups.listByMember(context.ownerUserId, query);
    }
}
