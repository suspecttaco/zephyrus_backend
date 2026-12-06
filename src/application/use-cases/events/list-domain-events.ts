import type { DomainAggregate, DomainEventType } from "../../../domain/domain-event-types.js";
import type { StoredDomainEvent } from "../../../domain/entities/domain-event.js";
import { UserRole } from "../../../domain/enums.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { EventVisibility, IEventRepository } from "../../../domain/repositories/event-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page, PageQuery, SortDirection } from "../../../domain/repositories/pagination.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface ListDomainEventsInput {
    context: AuthenticatedContext;
    filters: {
        type?: DomainEventType;
        aggregate?: DomainAggregate;
        aggregateId?: string;
        groupId?: string;
        from?: Date;
        to?: Date;
    };
    query: PageQuery & { sortBy?: "sequence" | "occurredAt"; order?: SortDirection };
}

export class ListDomainEvents {
    constructor(
        private readonly events: IEventRepository,
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
    ) {}

    async execute(input: ListDomainEventsInput): Promise<Page<StoredDomainEvent>> {
        const { context, filters } = input;
        assertPermission(context.role, Permission.RESOURCE_READ);
        if (filters.groupId !== undefined) {
            await authorizeInGroup({
                context,
                groupId: filters.groupId,
                permission: Permission.RESOURCE_READ,
                groups: this.groups,
                memberships: this.memberships,
            });
        }
        return this.events.search({ ...filters, ...input.query, visibility: await this.visibilityFor(context) });
    }

    private async visibilityFor(context: AuthenticatedContext): Promise<EventVisibility> {
        if (context.role === UserRole.HOUSEHOLD_ADMIN) return { kind: "admin", userId: context.ownerUserId };
        const memberships = await this.memberships.findByUser(context.ownerUserId);
        return {
            kind: "scoped",
            userId: context.ownerUserId,
            groupIds: memberships.map((membership) => membership.groupId),
        };
    }
}
