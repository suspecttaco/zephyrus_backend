import { AuditEntry } from "../../domain/entities/audit-entry.js";
import type { StoredAuditEntry } from "../../domain/entities/audit-entry.js";
import { SecurityAuditEntry } from "../../domain/entities/security-audit-entry.js";
import type { StoredSecurityAuditEntry } from "../../domain/entities/security-audit-entry.js";
import type {
    AuditSearchQuery,
    IAuditLogRepository,
    StoredAuditRecord,
} from "../../domain/repositories/audit-log-repository.js";
import { isPersonalAggregate } from "../../domain/personal-aggregates.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type { ISecurityAuditRepository } from "../../domain/repositories/security-audit-repository.js";
import type { SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

export class InMemoryAuditLogRepository implements IAuditLogRepository, ISecurityAuditRepository, SnapshotCapable {
    private entries: StoredAuditEntry[] = [];
    // Las altas quedan fuera de snapshot/rollback: una entrada de seguridad sobrevive al rollback de la operación de
    // negocio. Lo que sí se revierte es el borrado de sus datos personales.
    private readonly securityEntries: StoredSecurityAuditEntry[] = [];
    // Único y no restaurado en el rollback, como un BIGSERIAL: una secuencia usada no se reutiliza.
    private lastSequence = 0;
    private saved: { entries: StoredAuditEntry[]; erased: StoredSecurityAuditEntry[] } | null = null;

    append(entry: AuditEntry): Promise<StoredAuditEntry>;
    append(entry: SecurityAuditEntry): Promise<StoredSecurityAuditEntry>;
    append(entry: AuditEntry | SecurityAuditEntry): Promise<StoredAuditEntry | StoredSecurityAuditEntry> {
        this.lastSequence += 1;
        // Congelar el contenedor y la entrada: la bitácora no se reescribe ni por referencia.
        if (entry instanceof SecurityAuditEntry) {
            const stored: StoredSecurityAuditEntry = Object.freeze({
                sequence: this.lastSequence,
                entry: Object.freeze(entry),
            });
            this.securityEntries.push(stored);
            return Promise.resolve(stored);
        }
        const stored: StoredAuditEntry = Object.freeze({ sequence: this.lastSequence, entry: Object.freeze(entry) });
        this.entries.push(stored);
        return Promise.resolve(stored);
    }

    search(query: AuditSearchQuery): Promise<Page<StoredAuditRecord>> {
        const records: StoredAuditRecord[] = [
            ...this.entries.map((stored): StoredAuditRecord => Object.freeze({ kind: "domain", ...stored })),
            ...this.securityEntries.map((stored): StoredAuditRecord => Object.freeze({ kind: "security", ...stored })),
        ];
        const matching = records.filter((record) => {
            const { entry } = record;
            return (
                isVisible(record, query.visibility) &&
                (query.actorId === undefined || entry.actorId === query.actorId) &&
                (query.entity === undefined || entry.entity === query.entity) &&
                (query.entityId === undefined || entry.entityId === query.entityId) &&
                (query.action === undefined || entry.action === query.action) &&
                (query.outcome === undefined || outcomeOf(record) === query.outcome) &&
                (query.from === undefined || entry.occurredAt >= query.from) &&
                (query.to === undefined || entry.occurredAt < query.to)
            );
        });
        const key =
            query.sortBy === "occurredAt"
                ? (record: StoredAuditRecord) => record.entry.occurredAt.getTime()
                : (record: StoredAuditRecord) => record.sequence;
        return Promise.resolve(paginate(sortedBy(matching, key, query.order ?? "desc"), query));
    }

    eraseActor(userId: string, subject: string): Promise<void> {
        this.entries = this.entries.map((stored) => {
            const { entry } = stored;
            if (entry.actorId !== userId) return stored;
            const state = entry.groupId === null ? { before: null, after: null } : {};
            const erased = AuditEntry.restore({ ...entry.toProps(), ...state, ipAddress: null });
            return Object.freeze({ sequence: stored.sequence, entry: Object.freeze(erased) });
        });
        this.securityEntries.forEach((stored, index) => {
            const { actorId, subject: stamped } = stored.entry;
            if (actorId !== userId && !(actorId === null && stamped === subject)) return;
            const erased = SecurityAuditEntry.restore({ ...stored.entry.toProps(), ipAddress: null, subject: null });
            this.saved?.erased.push(stored);
            this.securityEntries[index] = Object.freeze({ sequence: stored.sequence, entry: erased });
        });
        return Promise.resolve();
    }

    snapshot(): void {
        this.saved = { entries: [...this.entries], erased: [] };
    }

    commit(): void {
        this.saved = null;
    }

    rollback(): void {
        if (this.saved) {
            this.entries = this.saved.entries;
            for (const original of this.saved.erased) {
                const index = this.securityEntries.findIndex((stored) => stored.sequence === original.sequence);
                this.securityEntries[index] = original;
            }
            this.saved = null;
        }
    }
}

function isVisible(record: StoredAuditRecord, visibility: AuditSearchQuery["visibility"]): boolean {
    if (visibility.kind === "all" || record.kind === "security") return true;
    const { entity, actorId, groupId } = record.entry;
    if (isPersonalAggregate(entity)) return actorId === visibility.userId;
    return groupId === null || visibility.groupIds.includes(groupId);
}

function outcomeOf(record: StoredAuditRecord): string {
    return record.kind === "security" ? record.entry.outcome : "success";
}
