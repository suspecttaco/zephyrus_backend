import type { DataSource } from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import type { SecurityAuditEntry, StoredSecurityAuditEntry } from "../../domain/entities/security-audit-entry.js";
import type { ISecurityAuditRepository } from "../../domain/repositories/security-audit-repository.js";
import { translatePersistenceError } from "./postgres-error-translator.js";
import { toSecurityAuditRow } from "./row-mappers.js";
import { auditLogSchema } from "./schemas/index.js";
import type { AuditLogRow } from "./schemas/index.js";

// No extiende PostgresRepository a propósito: escribe con dataSource.manager (conexión y confirmación propias) y
// nunca con TransactionContext, de modo que el rollback de la operación de negocio en curso no la arrastra.
export class PostgresSecurityAuditRepository implements ISecurityAuditRepository {
    constructor(private readonly dataSource: DataSource) {}

    async append(entry: SecurityAuditEntry): Promise<StoredSecurityAuditEntry> {
        try {
            const result = await this.dataSource.manager
                .createQueryBuilder()
                .insert()
                .into(auditLogSchema)
                // El tipo recursivo de TypeORM no admite el JSON abierto de antes/despues.
                .values(toSecurityAuditRow(entry) as QueryDeepPartialEntity<AuditLogRow>)
                .returning("seq")
                .updateEntity(false)
                .execute();
            const [{ seq }] = result.raw as { seq: string }[];
            return { sequence: Number(seq), entry };
        } catch (error) {
            throw translatePersistenceError(error);
        }
    }
}
