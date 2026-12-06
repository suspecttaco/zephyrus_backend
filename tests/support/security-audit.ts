import { randomUUID } from "node:crypto";
import { SecurityAuditEntry } from "../../src/domain/entities/security-audit-entry.js";
import type { SecurityAuditEntryProps } from "../../src/domain/entities/security-audit-entry.js";
import type { IAuditLogRepository } from "../../src/domain/repositories/audit-log-repository.js";
import { OUTCOME_OF, SecurityAuditAction, securityEntityOf } from "../../src/domain/security-audit-types.js";
import type { SecurityAuditRecorder, SecurityAttempt } from "../../src/application/security-audit-recorder.js";
import type { ISecurityAuditRepository } from "../../src/domain/repositories/security-audit-repository.js";
import type { StoredSecurityAuditEntry } from "../../src/domain/entities/security-audit-entry.js";

export const SUBJECT = "0123456789abcdef";

export function securityProps(overrides: Partial<SecurityAuditEntryProps> = {}): SecurityAuditEntryProps {
    const action = overrides.action ?? SecurityAuditAction.AUTH_LOGIN_FAILED;
    const base: SecurityAuditEntryProps = {
        id: randomUUID(),
        action,
        entity: securityEntityOf(action),
        entityId: null,
        actorId: null,
        ipAddress: "10.0.0.1",
        occurredAt: new Date("2026-11-22T10:00:00.000Z"),
        outcome: OUTCOME_OF[action],
        reason: null,
        resource: null,
        subject: null,
    };
    return {
        ...base,
        ...(action === "auth.login_failed" && { reason: "bad_password", subject: SUBJECT }),
        ...overrides,
    };
}

export function makeSecurityEntry(overrides: Partial<SecurityAuditEntryProps> = {}): SecurityAuditEntry {
    return SecurityAuditEntry.create(securityProps(overrides));
}

export async function allSecurity(audit: IAuditLogRepository) {
    const page = await audit.search({
        visibility: { kind: "all" },
        page: 1,
        limit: 100_000,
        sortBy: "sequence",
        order: "asc",
    });
    return page.items.flatMap((record) => (record.kind === "security" ? [record] : []));
}

export interface RecordingRecorder extends SecurityAuditRecorder {
    attempts: SecurityAttempt[];
}

export function recordingRecorder(): RecordingRecorder {
    const attempts: SecurityAttempt[] = [];
    return {
        attempts,
        record: (attempt) => {
            attempts.push(attempt);
            return Promise.resolve();
        },
    };
}

export function brokenSecurityRepository(
    mode: "throw" | "reject-late" | "never",
): ISecurityAuditRepository & { calls: number } {
    const repository = {
        calls: 0,
        append(): Promise<StoredSecurityAuditEntry> {
            repository.calls += 1;
            if (mode === "throw") throw new Error("falla sincrona");
            if (mode === "never") return new Promise(() => undefined);
            return new Promise((_resolve, reject) => {
                setTimeout(() => {
                    reject(new Error("falla tardia"));
                }, 30);
            });
        },
    };
    return repository;
}
