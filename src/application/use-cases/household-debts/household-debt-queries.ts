import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import type { HouseholdDebtCollection } from "../../../domain/entities/household-debt-collection.js";
import { HouseholdDebtStatus } from "../../../domain/enums.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtCollectionRepository } from "../../../domain/repositories/household-debt-collection-repository.js";
import type {
    HouseholdDebtSortField,
    IHouseholdDebtRepository,
} from "../../../domain/repositories/household-debt-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeDebt, isManager, roleInDebt } from "./household-debt-access.js";
import type { HouseholdDebtAccessRepositories, HouseholdDebtRole } from "./household-debt-access.js";

export interface HouseholdDebtView {
    debt: HouseholdDebt;
    role: HouseholdDebtRole;
}

export class GetHouseholdDebt {
    constructor(private readonly access: HouseholdDebtAccessRepositories) {}

    async execute(input: { context: AuthenticatedContext; debtId: string }): Promise<HouseholdDebtView> {
        const { debt, debtRole } = await authorizeDebt(
            this.access,
            input.context,
            input.debtId,
            Permission.RESOURCE_READ,
        );
        return { debt, role: debtRole };
    }
}

export interface ListHouseholdDebtsInput {
    context: AuthenticatedContext;
    groupId: string;
    role?: "creditor" | "debtor";
    status?: HouseholdDebtStatus;
    debtorId?: string;
    creditorId?: string;
    expenseId?: string;
    from?: Date;
    to?: Date;
    query: PageQuery & SortQuery<HouseholdDebtSortField>;
}

export class ListHouseholdDebts {
    constructor(
        private readonly groups: Pick<IGroupRepository, "findById">,
        private readonly memberships: Pick<IGroupMembershipRepository, "find" | "findActive">,
        private readonly debts: IHouseholdDebtRepository,
    ) {}

    async execute(input: ListHouseholdDebtsInput): Promise<Page<HouseholdDebtView>> {
        const { group, role } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        const manager = isManager(role);
        const userId = input.context.ownerUserId.toLowerCase();
        const page = await this.debts.search({
            ...input.query,
            groupId: group.id,
            visibleTo: { userId, manager },
            role: input.role,
            status: input.status,
            debtorId: input.debtorId,
            creditorId: input.creditorId,
            expenseId: input.expenseId,
            from: input.from,
            to: input.to,
        });
        return {
            items: page.items.map((debt) => ({ debt, role: roleInDebt(debt, userId, manager) ?? "manager" })),
            total: page.total,
        };
    }
}

export class ListHouseholdDebtCollections {
    constructor(
        private readonly access: HouseholdDebtAccessRepositories,
        private readonly collections: IHouseholdDebtCollectionRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        debtId: string;
        page: number;
        limit: number;
    }): Promise<Page<HouseholdDebtCollection>> {
        const { debt } = await authorizeDebt(this.access, input.context, input.debtId, Permission.RESOURCE_READ);
        return this.collections.search({ debtId: debt.id, page: input.page, limit: input.limit });
    }
}

export interface HouseholdDebtSummary {
    owedToMeInCents: number;
    iOweInCents: number;
    owedToMeCount: number;
    iOweCount: number;
    byPerson: { userId: string; owedToMeInCents: number; iOweInCents: number; disputedInCents: number }[];
    disputedInCents: number;
}

export function summarizeHouseholdDebts(debts: readonly HouseholdDebt[], userId: string): HouseholdDebtSummary {
    const me = userId.toLowerCase();
    const people = new Map<string, { owedToMeInCents: number; iOweInCents: number; disputedInCents: number }>();
    const summary: HouseholdDebtSummary = {
        owedToMeInCents: 0,
        iOweInCents: 0,
        owedToMeCount: 0,
        iOweCount: 0,
        byPerson: [],
        disputedInCents: 0,
    };
    for (const debt of debts) {
        if (!debt.isOpen) continue;
        const owedToMe = debt.creditorUserId === me;
        if (!owedToMe && debt.debtorUserId !== me) continue;
        const other = owedToMe ? debt.debtorUserId : debt.creditorUserId;
        const row = people.get(other) ?? { owedToMeInCents: 0, iOweInCents: 0, disputedInCents: 0 };
        if (owedToMe) {
            row.owedToMeInCents += debt.remainingInCents;
            summary.owedToMeInCents += debt.remainingInCents;
            summary.owedToMeCount += 1;
        } else {
            row.iOweInCents += debt.remainingInCents;
            summary.iOweInCents += debt.remainingInCents;
            summary.iOweCount += 1;
        }
        if (debt.status === HouseholdDebtStatus.DISPUTED) {
            row.disputedInCents += debt.remainingInCents;
            summary.disputedInCents += debt.remainingInCents;
        }
        people.set(other, row);
    }
    summary.byPerson = [...people]
        .map(([otherId, row]) => ({ userId: otherId, ...row }))
        .sort(
            (a, b) =>
                Math.abs(b.owedToMeInCents - b.iOweInCents) - Math.abs(a.owedToMeInCents - a.iOweInCents) ||
                (a.userId < b.userId ? -1 : 1),
        );
    return summary;
}

export class GetHouseholdDebtSummary {
    constructor(
        private readonly groups: Pick<IGroupRepository, "findById">,
        private readonly memberships: Pick<IGroupMembershipRepository, "find" | "findActive">,
        private readonly debts: IHouseholdDebtRepository,
    ) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<HouseholdDebtSummary> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        const open = await this.debts.findOpenInvolving(group.id, input.context.ownerUserId);
        return summarizeHouseholdDebts(open, input.context.ownerUserId);
    }
}
