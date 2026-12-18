import type { Budget } from "../../../domain/entities/budget.js";
import { Permission } from "../../../domain/permissions.js";
import type { BudgetSortField, IBudgetRepository } from "../../../domain/repositories/budget-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import { monthRange } from "../../month-range.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { MonthFilter } from "../../month-range.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface ListBudgetsInput {
    context: AuthenticatedContext;
    groupId: string;
    categoryId?: string;
    month?: MonthFilter;
    query: PageQuery & SortQuery<BudgetSortField>;
}

export class ListBudgets {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly budgets: IBudgetRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: ListBudgetsInput): Promise<Page<Budget>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        const range = input.month
            ? monthRange(input.month, this.now(), await this.zones.forUser(input.context.ownerUserId))
            : {};
        return this.budgets.search({ ...input.query, groupId: group.id, categoryId: input.categoryId, ...range });
    }
}
