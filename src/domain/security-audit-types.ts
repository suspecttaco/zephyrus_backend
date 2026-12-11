import { DomainAggregate, DomainEventType } from "./domain-event-types.js";

export const SecurityAuditAction = {
    AUTH_LOGIN_SUCCEEDED: "auth.login_succeeded",
    AUTH_LOGIN_FAILED: "auth.login_failed",
    AUTH_LOGIN_THROTTLED: "auth.login_throttled",
    AUTH_REGISTER_SUCCEEDED: "auth.register_succeeded",
    AUTH_REGISTER_FAILED: "auth.register_failed",
    ACCESS_DENIED: "access.denied",
    SECURITY_AUDIT_SUPPRESSED: "security.audit_suppressed",
    AUTH_REFRESH_REUSE_DETECTED: "auth.refresh_reuse_detected",
    AUTH_REFRESH_THROTTLED: "auth.refresh_throttled",
} as const;

export type SecurityAuditAction = (typeof SecurityAuditAction)[keyof typeof SecurityAuditAction];

export const SecurityAuditEntity = {
    AUTH: "auth",
    ACCESS: "access",
    SECURITY: "security",
} as const;

export type SecurityAuditEntity = (typeof SecurityAuditEntity)[keyof typeof SecurityAuditEntity];

export const AuditOutcome = {
    SUCCESS: "success",
    FAILURE: "failure",
    DENIED: "denied",
    THROTTLED: "throttled",
    SUPPRESSED: "suppressed",
} as const;

export type AuditOutcome = (typeof AuditOutcome)[keyof typeof AuditOutcome];

export const AuditReason = {
    UNKNOWN_SUBJECT: "unknown_subject",
    BAD_PASSWORD: "bad_password",
    RATE_LIMITED: "rate_limited",
    EMAIL_TAKEN: "email_taken",
    INSUFFICIENT_ROLE: "insufficient_role",
    NOT_OWNER_OR_MEMBER: "not_owner_or_member",
    POLICY_RULE: "policy_rule",
    BURST_KEY: "burst_key",
    BURST_IP: "burst_ip",
} as const;

export type AuditReason = (typeof AuditReason)[keyof typeof AuditReason];

export type DenialReason = "insufficient_role" | "not_owner_or_member" | "policy_rule";
export type LoginFailureReason = "unknown_subject" | "bad_password";

export type AuditAction = DomainEventType | SecurityAuditAction;
export type AuditEntity = DomainAggregate | SecurityAuditEntity;

export const OUTCOME_OF: Readonly<Record<SecurityAuditAction, AuditOutcome>> = {
    "auth.login_succeeded": AuditOutcome.SUCCESS,
    "auth.register_succeeded": AuditOutcome.SUCCESS,
    "auth.login_failed": AuditOutcome.FAILURE,
    "auth.register_failed": AuditOutcome.FAILURE,
    "auth.login_throttled": AuditOutcome.THROTTLED,
    "access.denied": AuditOutcome.DENIED,
    "security.audit_suppressed": AuditOutcome.SUPPRESSED,
    "auth.refresh_reuse_detected": AuditOutcome.FAILURE,
    "auth.refresh_throttled": AuditOutcome.THROTTLED,
};

export const REASONS_OF: Readonly<Record<SecurityAuditAction, readonly AuditReason[]>> = {
    "auth.login_succeeded": [],
    "auth.register_succeeded": [],
    "auth.login_failed": [AuditReason.UNKNOWN_SUBJECT, AuditReason.BAD_PASSWORD],
    "auth.login_throttled": [AuditReason.RATE_LIMITED],
    "auth.register_failed": [AuditReason.EMAIL_TAKEN],
    "access.denied": [AuditReason.INSUFFICIENT_ROLE, AuditReason.NOT_OWNER_OR_MEMBER, AuditReason.POLICY_RULE],
    "security.audit_suppressed": [AuditReason.BURST_KEY, AuditReason.BURST_IP],
    "auth.refresh_reuse_detected": [],
    "auth.refresh_throttled": [AuditReason.RATE_LIMITED],
};

export const ALL_AUDIT_ACTIONS: readonly AuditAction[] = [
    ...Object.values(DomainEventType),
    ...Object.values(SecurityAuditAction),
];

export const ALL_AUDIT_ENTITIES: readonly AuditEntity[] = [
    ...Object.values(DomainAggregate),
    ...Object.values(SecurityAuditEntity),
];

export function isSecurityAuditAction(value: unknown): value is SecurityAuditAction {
    return typeof value === "string" && (Object.values(SecurityAuditAction) as string[]).includes(value);
}

export function securityEntityOf(action: SecurityAuditAction): SecurityAuditEntity {
    return action.slice(0, action.indexOf(".")) as SecurityAuditEntity;
}
