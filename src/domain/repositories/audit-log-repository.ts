import type { AuditEntry, StoredAuditEntry } from "../entities/audit-entry.js";
import type { SecurityAuditEntry } from "../entities/security-audit-entry.js";
import type { AuditAction, AuditEntity, AuditOutcome } from "../security-audit-types.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

// `admin`: las entradas de seguridad siempre se ven; las de agregados personales solo si el actor es `userId`; las
// compartidas, solo si no tienen hogar o es uno de `groupIds`.
export type AuditVisibility = { kind: "all" } | { kind: "admin"; userId: string; groupIds: readonly string[] };

export interface AuditSearchQuery extends PageQuery, SortQuery<"sequence" | "occurredAt"> {
    actorId?: string;
    entity?: AuditEntity;
    entityId?: string;
    action?: AuditAction;
    outcome?: AuditOutcome;
    // from <= occurredAt < to
    from?: Date;
    to?: Date;
    // Obligatorio, como en eventos: ningún llamador puede olvidar la visibilidad.
    visibility: AuditVisibility;
}

export type StoredAuditRecord =
    | { kind: "domain"; sequence: number; entry: AuditEntry }
    | { kind: "security"; sequence: number; entry: SecurityAuditEntry };

// Sin update, delete ni save: la bitácora es solo-append y eso es una propiedad del puerto. La única excepción es el
// borrado de una cuenta.
export interface IAuditLogRepository {
    // Asigna la secuencia; en Postgres corre dentro de la transacción de la operación.
    append(entry: AuditEntry): Promise<StoredAuditEntry>;
    search(query: AuditSearchQuery): Promise<Page<StoredAuditRecord>>;
    // Quita IP y huella de las entradas del actor (y de las anónimas con la huella de su correo) y el estado de las
    // personales. Vive aquí, no en el puerto de seguridad, porque debe ir en la transacción del borrado.
    eraseActor(userId: string, subject: string): Promise<void>;
}
