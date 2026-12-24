import { UserRole } from "../../../domain/enums.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { GroupSortField, IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { viewGroups, type GroupView } from "./group-view.js";

export class ListGroups {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        query: PageQuery & SortQuery<GroupSortField>;
    }): Promise<Page<GroupView>> {
        const { context, query } = input;
        assertPermission(context.role, Permission.RESOURCE_READ);
        const page =
            context.role === UserRole.HOUSEHOLD_ADMIN
                ? await this.groups.list(query)
                : await this.groups.listByMember(context.ownerUserId, query);
        return { ...page, items: await viewGroups(this.memberships, page.items, context.ownerUserId) };
    }
}
