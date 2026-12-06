import { DomainValidationError } from "../errors.js";
import { requiredUuid } from "../json-state.js";
import {
    OUTCOME_OF,
    REASONS_OF,
    SecurityAuditAction,
    isSecurityAuditAction,
    securityEntityOf,
} from "../security-audit-types.js";
import type { AuditOutcome, AuditReason, SecurityAuditEntity } from "../security-audit-types.js";
import { validDate } from "../text.js";

const MAX_IP_LENGTH = 45;
const SUBJECT_PATTERN = /^[0-9a-f]{16}$/;
const RESOURCE_PATTERN = /^[A-Z]{3,7} \/[A-Za-z0-9_:./-]{0,190}$/;

export interface SecurityAuditEntryProps {
    id: string;
    action: SecurityAuditAction;
    entity: SecurityAuditEntity;
    entityId: string | null;
    actorId: string | null;
    ipAddress: string | null;
    occurredAt: Date;
    outcome: AuditOutcome;
    reason: AuditReason | null;
    resource: string | null;
    subject: string | null;
}

export interface StoredSecurityAuditEntry {
    sequence: number;
    entry: SecurityAuditEntry;
}

function optionalUuid(value: unknown, label: string): string | null {
    return value === null ? null : requiredUuid(value, label);
}

function validSubject(action: SecurityAuditAction, subject: unknown): string | null {
    if (!action.startsWith("auth.")) {
        if (subject !== null) throw new DomainValidationError("subject is only allowed on auth actions");
        return null;
    }
    if (subject === null) return null;
    if (typeof subject !== "string" || !SUBJECT_PATTERN.test(subject)) {
        throw new DomainValidationError("subject must be 16 lowercase hexadecimal characters");
    }
    return subject;
}

function validResource(action: SecurityAuditAction, resource: unknown): string | null {
    if (action === SecurityAuditAction.SECURITY_AUDIT_SUPPRESSED) {
        if (!isSecurityAuditAction(resource)) throw new DomainValidationError("resource must be an audit action");
        return resource;
    }
    if (action !== SecurityAuditAction.ACCESS_DENIED) {
        if (resource !== null) throw new DomainValidationError("resource is only allowed on access.denied");
        return null;
    }
    if (typeof resource !== "string" || !RESOURCE_PATTERN.test(resource)) {
        throw new DomainValidationError("resource must be a method and a route template");
    }
    return resource;
}

export class SecurityAuditEntry {
    readonly id: string;
    readonly action: SecurityAuditAction;
    readonly entity: SecurityAuditEntity;
    readonly entityId: string | null;
    readonly actorId: string | null;
    readonly ipAddress: string | null;
    readonly occurredAt: Date;
    readonly outcome: AuditOutcome;
    readonly reason: AuditReason | null;
    readonly resource: string | null;
    readonly subject: string | null;

    private constructor(props: SecurityAuditEntryProps) {
        this.id = props.id;
        this.action = props.action;
        this.entity = props.entity;
        this.entityId = props.entityId;
        this.actorId = props.actorId;
        this.ipAddress = props.ipAddress;
        this.occurredAt = props.occurredAt;
        this.outcome = props.outcome;
        this.reason = props.reason;
        this.resource = props.resource;
        this.subject = props.subject;
    }

    toProps(): SecurityAuditEntryProps {
        return {
            id: this.id,
            action: this.action,
            entity: this.entity,
            entityId: this.entityId,
            actorId: this.actorId,
            ipAddress: this.ipAddress,
            occurredAt: this.occurredAt,
            outcome: this.outcome,
            reason: this.reason,
            resource: this.resource,
            subject: this.subject,
        };
    }

    static create(props: SecurityAuditEntryProps): SecurityAuditEntry {
        const { action } = props;
        if (!isSecurityAuditAction(action)) throw new DomainValidationError(`unknown action ${String(action)}`);
        if (props.entity !== securityEntityOf(action)) {
            throw new DomainValidationError("the entity does not match the action");
        }
        if (props.outcome !== OUTCOME_OF[action]) {
            throw new DomainValidationError("the outcome does not match the action");
        }
        const allowed = REASONS_OF[action];
        if (allowed.length === 0 ? props.reason !== null : !allowed.some((reason) => reason === props.reason)) {
            throw new DomainValidationError("the reason does not match the action");
        }
        const { ipAddress } = props;
        if (ipAddress !== null && (typeof ipAddress !== "string" || !ipAddress || ipAddress.length > MAX_IP_LENGTH)) {
            throw new DomainValidationError("ipAddress must be null or a short non-empty text");
        }
        return Object.freeze(
            new SecurityAuditEntry({
                id: requiredUuid(props.id, "audit entry id"),
                action,
                entity: props.entity,
                entityId: optionalUuid(props.entityId, "entityId"),
                actorId: optionalUuid(props.actorId, "actorId"),
                ipAddress,
                occurredAt: validDate(props.occurredAt, "occurredAt"),
                outcome: props.outcome,
                reason: props.reason,
                resource: validResource(action, props.resource),
                subject: validSubject(action, props.subject),
            }),
        );
    }

    static restore(props: SecurityAuditEntryProps): SecurityAuditEntry {
        return SecurityAuditEntry.create(props);
    }
}
