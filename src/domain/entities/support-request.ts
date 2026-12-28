import { DomainValidationError } from "../errors.js";

export const SupportKind = { EMAIL_CHANGE: "email_change", PASSWORD_LINK: "password_link" } as const;
export type SupportKind = (typeof SupportKind)[keyof typeof SupportKind];

export const SupportStatus = {
    PENDING: "PENDING",
    SENT: "SENT",
    AWAITING_CONFIRMATION: "AWAITING_CONFIRMATION",
    SCHEDULED: "SCHEDULED",
    APPLIED: "APPLIED",
    CANCELLED: "CANCELLED",
    EXPIRED: "EXPIRED",
    FAILED: "FAILED",
} as const;
export type SupportStatus = (typeof SupportStatus)[keyof typeof SupportStatus];

export const SupportCanceller = { ADMIN: "ADMIN", USER: "USER", OLD_EMAIL: "OLD_EMAIL" } as const;
export type SupportCanceller = (typeof SupportCanceller)[keyof typeof SupportCanceller];

export const SupportFailure = {
    EMAIL_TAKEN: "email_taken",
    ACCOUNT_CHANGED: "account_changed",
    ACCOUNT_UNAVAILABLE: "account_unavailable",
    REQUESTER_NOT_ADMIN: "requester_not_admin",
    NOTICE_UNDELIVERABLE: "notice_undeliverable",
    UNDELIVERABLE: "undeliverable",
} as const;
export type SupportFailure = (typeof SupportFailure)[keyof typeof SupportFailure];

export const SUPPORT_REASON_MIN_LENGTH = 10;
export const SUPPORT_REASON_MAX_LENGTH = 500;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const SUPPORT_CONFIRMATION_MS = 48 * HOUR_MS;
export const SUPPORT_NOTICE_DEADLINE_MS = 48 * HOUR_MS;
export const SUPPORT_CANCEL_WINDOW_MS = 24 * HOUR_MS;
export const SUPPORT_LINK_DEADLINE_MS = HOUR_MS;
export const SUPPORT_APPLIED_DEADLINE_MS = 48 * HOUR_MS;

const RETRY_MINUTES = [1, 5, 15, 60];

export interface SupportRequestProps {
    id: string;
    userId: string;
    requestedBy: string;
    kind: SupportKind;
    status: SupportStatus;
    reason: string;
    previousEmail: string;
    newEmail: string | null;
    createdAt: Date;
    expiresAt: Date | null;
    confirmedAt: Date | null;
    noticeSentAt: Date | null;
    appliesAt: Date | null;
    closedAt: Date | null;
    cancelledBy: SupportCanceller | null;
    failureReason: SupportFailure | null;
    deliveryAttempts: number;
    // Próximo instante en que hay algo que hacer con la solicitud; null cuando ya no queda nada.
    nextAttemptAt: Date | null;
    deliveredAt: Date | null;
    previousNoticePending: boolean;
}

export interface NewSupportRequest {
    id: string;
    userId: string;
    requestedBy: string;
    reason: string;
    previousEmail: string;
    now: Date;
}

const after = (at: Date, ms: number): Date => new Date(at.getTime() + ms);

export class SupportRequest {
    private constructor(private readonly props: SupportRequestProps) {}

    static passwordLink(input: NewSupportRequest): SupportRequest {
        return SupportRequest.create(input, SupportKind.PASSWORD_LINK, null, SUPPORT_LINK_DEADLINE_MS);
    }

    static emailChange(input: NewSupportRequest & { newEmail: string }): SupportRequest {
        return SupportRequest.create(input, SupportKind.EMAIL_CHANGE, input.newEmail, SUPPORT_CONFIRMATION_MS);
    }

    static restore(props: SupportRequestProps): SupportRequest {
        return new SupportRequest({ ...props });
    }

    private static create(
        input: NewSupportRequest,
        kind: SupportKind,
        newEmail: string | null,
        lifetimeMs: number,
    ): SupportRequest {
        const reason = input.reason.trim();
        if (reason.length < SUPPORT_REASON_MIN_LENGTH || reason.length > SUPPORT_REASON_MAX_LENGTH) {
            throw new DomainValidationError("invalid support reason");
        }
        const { now, ...rest } = input;
        return new SupportRequest({
            id: rest.id,
            userId: rest.userId,
            requestedBy: rest.requestedBy,
            previousEmail: rest.previousEmail,
            reason,
            kind,
            newEmail,
            status: kind === SupportKind.PASSWORD_LINK ? SupportStatus.PENDING : SupportStatus.AWAITING_CONFIRMATION,
            createdAt: now,
            expiresAt: after(now, lifetimeMs),
            confirmedAt: null,
            noticeSentAt: null,
            appliesAt: null,
            closedAt: null,
            cancelledBy: null,
            failureReason: null,
            deliveryAttempts: 0,
            nextAttemptAt: now,
            deliveredAt: null,
            previousNoticePending: false,
        });
    }

    get id(): string {
        return this.props.id;
    }
    get userId(): string {
        return this.props.userId;
    }
    get requestedBy(): string {
        return this.props.requestedBy;
    }
    get kind(): SupportKind {
        return this.props.kind;
    }
    get status(): SupportStatus {
        return this.props.status;
    }
    get reason(): string {
        return this.props.reason;
    }
    get previousEmail(): string {
        return this.props.previousEmail;
    }
    get newEmail(): string | null {
        return this.props.newEmail;
    }
    get createdAt(): Date {
        return this.props.createdAt;
    }
    get expiresAt(): Date | null {
        return this.props.expiresAt;
    }
    get confirmedAt(): Date | null {
        return this.props.confirmedAt;
    }
    get noticeSentAt(): Date | null {
        return this.props.noticeSentAt;
    }
    get appliesAt(): Date | null {
        return this.props.appliesAt;
    }
    get closedAt(): Date | null {
        return this.props.closedAt;
    }
    get cancelledBy(): SupportCanceller | null {
        return this.props.cancelledBy;
    }
    get failureReason(): SupportFailure | null {
        return this.props.failureReason;
    }
    get deliveryAttempts(): number {
        return this.props.deliveryAttempts;
    }
    get nextAttemptAt(): Date | null {
        return this.props.nextAttemptAt;
    }
    get deliveredAt(): Date | null {
        return this.props.deliveredAt;
    }
    get previousNoticePending(): boolean {
        return this.props.previousNoticePending;
    }

    toProps(): SupportRequestProps {
        return { ...this.props };
    }

    isOpen(): boolean {
        return this.status === SupportStatus.AWAITING_CONFIRMATION || this.status === SupportStatus.SCHEDULED;
    }

    isDue(now: Date): boolean {
        return this.nextAttemptAt !== null && this.nextAttemptAt <= now;
    }

    // Instante a partir del cual ya no se intenta el correo pendiente y la solicitud se cierra.
    deliveryDeadline(): Date | null {
        if (this.status === SupportStatus.PENDING || this.status === SupportStatus.AWAITING_CONFIRMATION) {
            return this.expiresAt;
        }
        if (this.status === SupportStatus.SCHEDULED && this.noticeSentAt === null && this.confirmedAt !== null) {
            return after(this.confirmedAt, SUPPORT_NOTICE_DEADLINE_MS);
        }
        if (this.status === SupportStatus.APPLIED && this.closedAt !== null) {
            return after(this.closedAt, SUPPORT_APPLIED_DEADLINE_MS);
        }
        return null;
    }

    claimDelivery(now: Date): SupportRequest {
        const attempts = this.deliveryAttempts + 1;
        const minutes = RETRY_MINUTES[Math.min(attempts, RETRY_MINUTES.length) - 1];
        return this.copy({ deliveryAttempts: attempts, nextAttemptAt: this.capped(after(now, minutes * MINUTE_MS)) });
    }

    postpone(now: Date): SupportRequest {
        return this.copy({ nextAttemptAt: this.capped(after(now, HOUR_MS)) });
    }

    delivered(now: Date): SupportRequest {
        switch (this.status) {
            case SupportStatus.PENDING:
                return this.copy({ status: SupportStatus.SENT, deliveredAt: now, closedAt: now, nextAttemptAt: null });
            case SupportStatus.AWAITING_CONFIRMATION:
                return this.copy({ deliveredAt: now, nextAttemptAt: this.expiresAt });
            case SupportStatus.SCHEDULED: {
                const appliesAt = after(now, SUPPORT_CANCEL_WINDOW_MS);
                return this.copy({ deliveredAt: now, noticeSentAt: now, appliesAt, nextAttemptAt: appliesAt });
            }
            case SupportStatus.APPLIED:
                return this.copy({
                    deliveredAt: now,
                    nextAttemptAt: this.previousNoticePending ? this.nextAttemptAt : null,
                });
            default:
                throw new DomainValidationError("no email is pending for this request");
        }
    }

    previousNotified(): SupportRequest {
        this.assertStatus(SupportStatus.APPLIED);
        return this.copy({
            previousNoticePending: false,
            nextAttemptAt: this.deliveredAt === null ? this.nextAttemptAt : null,
        });
    }

    // El cambio ya es un hecho: solo se deja de insistir con sus correos.
    abandonDelivery(): SupportRequest {
        this.assertStatus(SupportStatus.APPLIED);
        return this.copy({ previousNoticePending: false, nextAttemptAt: null });
    }

    confirm(now: Date): SupportRequest {
        this.assertStatus(SupportStatus.AWAITING_CONFIRMATION);
        return this.copy({
            status: SupportStatus.SCHEDULED,
            confirmedAt: now,
            deliveredAt: null,
            deliveryAttempts: 0,
            nextAttemptAt: now,
        });
    }

    cancel(by: SupportCanceller, now: Date): SupportRequest {
        if (!this.isOpen()) throw new DomainValidationError("the request is not open");
        return this.close(SupportStatus.CANCELLED, now, { cancelledBy: by });
    }

    apply(now: Date, notifyPrevious: boolean): SupportRequest {
        this.assertStatus(SupportStatus.SCHEDULED);
        if (this.appliesAt === null || this.appliesAt > now) {
            throw new DomainValidationError("the change cannot be applied yet");
        }
        return this.copy({
            status: SupportStatus.APPLIED,
            closedAt: now,
            deliveredAt: null,
            deliveryAttempts: 0,
            nextAttemptAt: now,
            previousNoticePending: notifyPrevious,
        });
    }

    fail(failureReason: SupportFailure, now: Date): SupportRequest {
        if (!this.isOpen() && this.status !== SupportStatus.PENDING) {
            throw new DomainValidationError("the request is already closed");
        }
        return this.close(SupportStatus.FAILED, now, { failureReason });
    }

    expire(now: Date): SupportRequest {
        this.assertStatus(SupportStatus.AWAITING_CONFIRMATION);
        return this.close(SupportStatus.EXPIRED, now);
    }

    private assertStatus(status: SupportStatus): void {
        if (this.status !== status) throw new DomainValidationError("invalid support request transition");
    }

    private capped(next: Date): Date {
        const deadline = this.deliveryDeadline();
        return deadline !== null && deadline < next ? deadline : next;
    }

    private close(status: SupportStatus, now: Date, extra: Partial<SupportRequestProps> = {}): SupportRequest {
        return this.copy({ ...extra, status, closedAt: now, nextAttemptAt: null });
    }

    private copy(changes: Partial<SupportRequestProps>): SupportRequest {
        return new SupportRequest({ ...this.props, ...changes });
    }
}
