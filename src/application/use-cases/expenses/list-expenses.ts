import { Permission } from "../../../domain/permissions.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { ExpenseSortField } from "../../../domain/repositories/expense-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { monthRange } from "../../month-range.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { MonthFilter } from "../../month-range.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { participationsByExpense } from "../group-expense-participations.js";
import type { ExpenseWithParticipations } from "./create-expense-for-group.js";

export interface ListExpensesInput {
    context: AuthenticatedContext;
    groupId: string;
    categoryId?: string;
    month?: MonthFilter;
    from?: Date;
    to?: Date;
    query: PageQuery & SortQuery<ExpenseSortField>;
}

export class ListExpenses {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly expenses: IExpenseRepository,
        private readonly participations: IExpenseParticipationRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: ListExpensesInput): Promise<Page<ExpenseWithParticipations>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        const range = input.month
            ? monthRange(input.month, this.now(), await this.zones.forUser(input.context.ownerUserId))
            : { from: input.from, to: input.to };
        const page = await this.expenses.search({
            ...input.query,
            groupId: group.id,
            categoryId: input.categoryId,
            ...range,
        });
        const shares = await participationsByExpense(this.participations, page.items);
        return {
            items: page.items.map((expense) => ({ expense, participations: shares.get(expense.id) ?? [] })),
            total: page.total,
        };
    }
}
