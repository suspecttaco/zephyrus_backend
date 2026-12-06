import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IAuditLogRepository, StoredAuditRecord } from "../../../domain/repositories/audit-log-repository.js";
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
    constructor(private readonly audit: IAuditLogRepository) {}

    async execute(input: ListAuditLogsInput): Promise<Page<StoredAuditRecord>> {
        assertPermission(input.context.role, Permission.AUDIT_READ);
        // Solo el administrador llega aquí (AUDIT_READ): ve la bitácora salvo los estados de cuentas y movimientos ajenos.
        return this.audit.search({
            ...input.filters,
            ...input.query,
            visibility: { kind: "admin", userId: input.context.ownerUserId },
        });
    }
}
