import type { ShoppingListStatus } from "../../../domain/enums.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type {
    IShoppingListRepository,
    ShoppingListSortField,
} from "../../../domain/repositories/shopping-list-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { EMPTY_SUMMARY } from "./get-shopping-list.js";
import type { ShoppingListWithSummary } from "./get-shopping-list.js";

export class ListShoppingLists {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly shoppingLists: IShoppingListRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        status?: ShoppingListStatus;
        query: PageQuery & SortQuery<ShoppingListSortField>;
    }): Promise<Page<ShoppingListWithSummary>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        const page = await this.shoppingLists.search({ ...input.query, groupId: group.id, status: input.status });
        const summaries = await this.shoppingLists.summarize(page.items.map((list) => list.id));
        return {
            items: page.items.map((list) => ({ list, summary: summaries.get(list.id) ?? EMPTY_SUMMARY })),
            total: page.total,
        };
    }
}
