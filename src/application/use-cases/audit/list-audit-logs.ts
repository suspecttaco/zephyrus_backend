import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IAuditLogRepository, StoredAuditRecord } from "../../../domain/repositories/audit-log-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { Page, PageQuery, SortDirection } from "../../../domain/repositories/pagination.js";
import type { AuditAction, AuditEntity, AuditOutcome } from "../../../domain/security-audit-types.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface ListAuditLogsInput {
    context: AuthenticatedContext;
    filters: {
        actorId?: string;
        entity?: AuditEntity;
        entityId?: string;
        action?: AuditAction;
        outcome?: AuditOutcome;
        from?: Date;
        to?: Date;
    };
    query: PageQuery & { sortBy?: "sequence" | "occurredAt"; order?: SortDirection };
}

export class ListAuditLogs {
    constructor(
        private readonly audit: IAuditLogRepository,
        private readonly memberships: Pick<IGroupMembershipRepository, "findByUser">,
    ) {}

    async execute(input: ListAuditLogsInput): Promise<Page<StoredAuditRecord>> {
        assertPermission(input.context.role, Permission.AUDIT_READ);
        const userId = input.context.ownerUserId;
        const memberships = await this.memberships.findByUser(userId);
        return this.audit.search({
            ...input.filters,
            ...input.query,
            visibility: { kind: "admin", userId, groupIds: memberships.map((membership) => membership.groupId) },
        });
    }
}
