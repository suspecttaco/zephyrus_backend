import type { SecurityAuditEntry, StoredSecurityAuditEntry } from "../entities/security-audit-entry.js";

// Solo-append, como IAuditLogRepository, pero fuera de la transacción de negocio.
export interface ISecurityAuditRepository {
    append(entry: SecurityAuditEntry): Promise<StoredSecurityAuditEntry>;
}
