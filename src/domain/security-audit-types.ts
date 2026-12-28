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
    AUTH_PASSWORD_RESET_REQUESTED: "auth.password_reset_requested",
    AUTH_PASSWORD_RESET_COMPLETED: "auth.password_reset_completed",
    AUTH_PASSWORD_CHANGED: "auth.password_changed",
    AUTH_EMAIL_VERIFIED: "auth.email_verified",
    AUTH_ACCOUNT_TOKEN_REJECTED: "auth.account_token_rejected",
    AUTH_PASSWORD_CHANGE_FAILED: "auth.password_change_failed",
    AUTH_ACCOUNT_EMAIL_THROTTLED: "auth.account_email_throttled",
    AUTH_CHANGE_CODE_REQUESTED: "auth.change_code_requested",
    AUTH_CHANGE_CODE_REJECTED: "auth.change_code_rejected",
    AUTH_ACCOUNT_DELETED: "auth.account_deleted",
    AUTH_ACCOUNT_DELETION_BLOCKED: "auth.account_deletion_blocked",
    AUTH_GOOGLE_LINKED: "auth.google_linked",
    AUTH_GOOGLE_UNLINKED: "auth.google_unlinked",
    AUTH_GOOGLE_REJECTED: "auth.google_rejected",
} as const;

export type SecurityAuditAction = (typeof SecurityAuditAction)[keyof typeof SecurityAuditAction];

// Filas que cualquiera puede provocar desde fuera: tienen tope diario propio.
export const NOISE_SECURITY_ACTIONS: readonly SecurityAuditAction[] = [
    SecurityAuditAction.AUTH_LOGIN_FAILED,
    SecurityAuditAction.AUTH_LOGIN_THROTTLED,
    SecurityAuditAction.AUTH_REGISTER_FAILED,
    SecurityAuditAction.AUTH_REFRESH_THROTTLED,
    SecurityAuditAction.AUTH_ACCOUNT_EMAIL_THROTTLED,
    SecurityAuditAction.AUTH_ACCOUNT_TOKEN_REJECTED,
    SecurityAuditAction.ACCESS_DENIED,
    SecurityAuditAction.SECURITY_AUDIT_SUPPRESSED,
];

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
    INVALID_TOKEN: "invalid_token",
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
    "auth.password_reset_requested": AuditOutcome.SUCCESS,
    "auth.password_reset_completed": AuditOutcome.SUCCESS,
    "auth.password_changed": AuditOutcome.SUCCESS,
    "auth.email_verified": AuditOutcome.SUCCESS,
    "auth.account_token_rejected": AuditOutcome.FAILURE,
    "auth.password_change_failed": AuditOutcome.FAILURE,
    "auth.account_email_throttled": AuditOutcome.THROTTLED,
    "auth.change_code_requested": AuditOutcome.SUCCESS,
    "auth.change_code_rejected": AuditOutcome.FAILURE,
    "auth.account_deleted": AuditOutcome.SUCCESS,
    "auth.account_deletion_blocked": AuditOutcome.FAILURE,
    "auth.google_linked": AuditOutcome.SUCCESS,
    "auth.google_unlinked": AuditOutcome.SUCCESS,
    "auth.google_rejected": AuditOutcome.FAILURE,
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
    "auth.password_reset_requested": [],
    "auth.password_reset_completed": [],
    "auth.password_changed": [],
    "auth.email_verified": [],
    "auth.account_token_rejected": [AuditReason.INVALID_TOKEN],
    "auth.password_change_failed": [AuditReason.BAD_PASSWORD],
    "auth.account_email_throttled": [AuditReason.RATE_LIMITED],
    "auth.change_code_requested": [],
    "auth.change_code_rejected": [],
    "auth.account_deleted": [],
    "auth.account_deletion_blocked": [],
    "auth.google_linked": [],
    "auth.google_unlinked": [],
    "auth.google_rejected": [],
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
