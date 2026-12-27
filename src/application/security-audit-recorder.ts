import { randomUUID } from "node:crypto";
import { SecurityAuditEntry } from "../domain/entities/security-audit-entry.js";
import type { ISecurityAuditRepository } from "../domain/repositories/security-audit-repository.js";
import { AuditReason, OUTCOME_OF, SecurityAuditAction, securityEntityOf } from "../domain/security-audit-types.js";
import type { DenialReason, LoginFailureReason } from "../domain/security-audit-types.js";
import { log } from "./logging/logger.js";
import type { Logger } from "./logging/logger.js";
import { SecurityAuditLimiter } from "./security-audit-limiter.js";
import type { SubjectFingerprint } from "./security-subject-fingerprint.js";

export const DEFAULT_SECURITY_AUDIT_WRITE_TIMEOUT_MS = 2000;

export type SecurityAttempt =
    | { action: "auth.login_succeeded"; ipAddress: string | null; actorId: string }
    | {
          action: "auth.login_failed";
          ipAddress: string | null;
          reason: LoginFailureReason;
          identifier: string;
          actorId: string | null;
      }
    | { action: "auth.login_throttled"; ipAddress: string | null; identifier: string }
    | { action: "auth.refresh_throttled"; ipAddress: string | null }
    | { action: "auth.refresh_reuse_detected"; ipAddress: string | null; actorId: string }
    | { action: "auth.register_succeeded"; ipAddress: string | null; actorId: string }
    | { action: "auth.register_failed"; ipAddress: string | null; identifier: string }
    | { action: "auth.password_reset_requested"; ipAddress: string | null; identifier: string }
    | { action: "auth.password_reset_completed"; ipAddress: string | null; actorId: string }
    | { action: "auth.password_changed"; ipAddress: string | null; actorId: string }
    | { action: "auth.email_verified"; ipAddress: string | null; actorId: string }
    | { action: "auth.account_token_rejected"; ipAddress: string | null }
    | { action: "auth.password_change_failed"; ipAddress: string | null; actorId: string }
    | { action: "auth.account_email_throttled"; ipAddress: string | null; identifier?: string }
    | { action: "auth.change_code_requested"; ipAddress: string | null; actorId: string }
    | { action: "auth.change_code_rejected"; ipAddress: string | null; actorId: string }
    | { action: "auth.account_deleted"; ipAddress: null; actorId: string; entityId: string }
    | { action: "auth.account_deletion_blocked"; ipAddress: string | null; actorId: string }
    | { action: "auth.google_linked"; ipAddress: string | null; actorId: string }
    | { action: "auth.google_unlinked"; ipAddress: string | null; actorId: string }
    | { action: "auth.google_rejected"; ipAddress: string | null; actorId: string | null; identifier?: string }
    | {
          action: "access.denied";
          ipAddress: string | null;
          actorId: string | null;
          reason: DenialReason;
          resource: string;
          entityId: string | null;
      };

export interface SecurityAuditRecorder {
    // Nunca rechaza: la traza es de mejor esfuerzo y no puede cambiar la respuesta.
    record(attempt: SecurityAttempt): Promise<void>;
}

export const noopSecurityAuditRecorder: SecurityAuditRecorder = {
    record: () => Promise.resolve(),
};

export interface BestEffortSecurityAuditRecorderDeps {
    repository: ISecurityAuditRepository;
    fingerprint: SubjectFingerprint;
    limiter?: SecurityAuditLimiter;
    clock?: () => Date;
    ids?: () => string;
    writeTimeoutMs?: number;
    logger?: Logger;
}

const FIXED_REASONS: Partial<Record<SecurityAuditAction, AuditReason>> = {
    "auth.login_throttled": AuditReason.RATE_LIMITED,
    "auth.refresh_throttled": AuditReason.RATE_LIMITED,
    "auth.account_email_throttled": AuditReason.RATE_LIMITED,
    "auth.register_failed": AuditReason.EMAIL_TAKEN,
    "auth.account_token_rejected": AuditReason.INVALID_TOKEN,
    "auth.password_change_failed": AuditReason.BAD_PASSWORD,
};

interface Pending {
    entry: Parameters<typeof SecurityAuditEntry.create>[0];
}

export class BestEffortSecurityAuditRecorder implements SecurityAuditRecorder {
    private readonly repository: ISecurityAuditRepository;
    private readonly fingerprint: SubjectFingerprint;
    private readonly clock: () => Date;
    private readonly limiter: SecurityAuditLimiter;
    private readonly ids: () => string;
    private readonly writeTimeoutMs: number;
    private readonly logger: Logger;

    constructor(deps: BestEffortSecurityAuditRecorderDeps) {
        this.repository = deps.repository;
        this.fingerprint = deps.fingerprint;
        this.clock = deps.clock ?? (() => new Date());
        this.limiter = deps.limiter ?? new SecurityAuditLimiter(undefined, this.clock);
        this.ids = deps.ids ?? randomUUID;
        this.writeTimeoutMs = deps.writeTimeoutMs ?? DEFAULT_SECURITY_AUDIT_WRITE_TIMEOUT_MS;
        this.logger = deps.logger ?? log;
    }

    async record(attempt: SecurityAttempt): Promise<void> {
        let pending: Pending | null | undefined;
        try {
            pending = this.plan(attempt);
            if (pending === null) return;
            await this.write(SecurityAuditEntry.create(pending.entry));
        } catch (error) {
            this.reportFailure(pending?.entry.action ?? attempt.action, pending?.entry ?? null, error);
        }
    }

    private plan(attempt: SecurityAttempt): Pending | null {
        const subject =
            "identifier" in attempt && attempt.identifier !== undefined
                ? this.fingerprint.of(attempt.identifier)
                : null;
        const actorId = "actorId" in attempt ? attempt.actorId : null;
        const resource = attempt.action === SecurityAuditAction.ACCESS_DENIED ? attempt.resource : null;
        const admission = this.limiter.admit({
            action: attempt.action,
            ip: attempt.ipAddress,
            principal: actorId ?? subject ?? "-",
            resource,
        });
        if (admission.kind === "drop") {
            if (admission.firstInWindow) {
                this.logger.error("security_audit_dropped");
            }
            return null;
        }
        const base = {
            id: this.ids(),
            ipAddress: attempt.ipAddress,
            occurredAt: this.clock(),
        };
        if (admission.kind === "suppress") {
            if (admission.marker === null) return null;
            const action = SecurityAuditAction.SECURITY_AUDIT_SUPPRESSED;
            return {
                entry: {
                    ...base,
                    action,
                    entity: securityEntityOf(action),
                    entityId: null,
                    actorId,
                    outcome: OUTCOME_OF[action],
                    reason: admission.marker === "burst_key" ? AuditReason.BURST_KEY : AuditReason.BURST_IP,
                    resource: attempt.action,
                    subject: null,
                },
            };
        }
        const reason = "reason" in attempt ? attempt.reason : (FIXED_REASONS[attempt.action] ?? null);
        return {
            entry: {
                ...base,
                action: attempt.action,
                entity: securityEntityOf(attempt.action),
                entityId: "entityId" in attempt ? attempt.entityId : actorId,
                actorId,
                outcome: OUTCOME_OF[attempt.action],
                reason,
                resource,
                subject,
            },
        };
    }

    private async write(entry: SecurityAuditEntry): Promise<void> {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                reject(new Error("security audit write timed out"));
            }, this.writeTimeoutMs);
            timer.unref();
        });
        // Un append que falla después de expirar no debe quedar como rechazo sin manejar.
        const append = (async () => this.repository.append(entry))();
        append.catch(() => undefined);
        try {
            await Promise.race([append, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    // Sin IP, sujeto ni correo: la consola nunca lleva datos personales (coherente con la bitácora de dominio).
    private reportFailure(action: string, pending: Pending["entry"] | null, error: unknown): void {
        this.logger.error("security_audit_write_failed", {
            action,
            outcome: pending?.outcome ?? null,
            reason: pending?.reason ?? null,
            actorId: pending?.actorId ?? null,
            error: error instanceof Error ? error.name : "UnknownError",
        });
    }
}
