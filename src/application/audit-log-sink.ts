import { randomUUID } from "node:crypto";
import { AuditEntry } from "../domain/entities/audit-entry.js";
import type { StoredDomainEvent } from "../domain/entities/domain-event.js";
import type { IAuditLogRepository } from "../domain/repositories/audit-log-repository.js";
import type { TransactionalEventSink } from "./domain-event-recorder.js";

// No distingue tipos: un tipo nuevo del catálogo queda auditado sin tocar este sink.
export class AuditLogSink implements TransactionalEventSink {
    constructor(
        private readonly audit: IAuditLogRepository,
        private readonly ids: () => string = randomUUID,
    ) {}

    async onRecorded(stored: StoredDomainEvent): Promise<void> {
        await this.audit.append(AuditEntry.fromEvent(stored.event, this.ids()));
    }
}
