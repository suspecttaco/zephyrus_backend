import { Permission } from "../../../domain/permissions.js";
import type { IEventRepository } from "../../../domain/repositories/event-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type {
    HouseholdSummary,
    IHouseholdProjectionRepository,
    SummaryFilter,
} from "../../../domain/repositories/household-projection-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface HouseholdSummaryResult {
    groupId: string;
    summary: HouseholdSummary;
    // Conservador y global: es true si el log tiene eventos posteriores al checkpoint, aunque sean de otros hogares.
    stale: boolean;
}

export class GetHouseholdSummary {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly projection: IHouseholdProjectionRepository,
        private readonly events: IEventRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        filter: SummaryFilter;
    }): Promise<HouseholdSummaryResult> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        // El checkpoint se lee antes que el resumen: stale solo es false si el resumen incluye al menos hasta él.
        const checkpoint = await this.projection.checkpoint();
        const summary = await this.projection.summarize(group.id, input.filter);
        const stale = (await this.events.readAfter(checkpoint, 1)).length > 0;
        return { groupId: group.id, summary, stale };
    }
}
