import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import { passThroughGroupViewCache } from "../../group-view-cache.js";
import type { GroupViewCache } from "../../group-view-cache.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { GetGroupLedger, GroupLedgerEntry } from "../get-group-ledger.js";

export interface GroupLedgerPageInput {
    context: AuthenticatedContext;
    groupId: string;
    query: { page: number; limit: number };
}

export class GetGroupLedgerPage {
    constructor(
        private readonly deps: {
            groups: IGroupRepository;
            memberships: IGroupMembershipRepository;
            ledger: GetGroupLedger;
            views?: GroupViewCache;
        },
    ) {}

    async execute(input: GroupLedgerPageInput): Promise<Page<GroupLedgerEntry>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.deps.groups,
            memberships: this.deps.memberships,
        });
        const { page, limit } = input.query;
        const views = this.deps.views ?? passThroughGroupViewCache;
        const entries = await views.read({ groupId: group.id, view: "ledger" }, () =>
            this.deps.ledger.execute(group.id),
        );
        // La paginación va después de la caché: se guarda una sola lista por hogar, no una por página.
        return { items: entries.slice((page - 1) * limit, page * limit), total: entries.length };
    }
}
