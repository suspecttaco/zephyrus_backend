import { DomainValidationError } from "../errors.js";

export const RefreshRevocationReason = {
    LOGOUT: "logout",
    REUSE: "reuse",
    EVICTED: "evicted",
    USER_DELETED: "user_deleted",
    ADMIN: "admin",
    PASSWORD_RESET: "password_reset",
    PASSWORD_CHANGED: "password_changed",
} as const;

export type RefreshRevocationReason = (typeof RefreshRevocationReason)[keyof typeof RefreshRevocationReason];

export interface RefreshLifetimes {
    idleTtlMs: number;
    absoluteTtlMs: number;
}

export interface RefreshSessionProps {
    id: string;
    familyId: string;
    userId: string;
    tokenHash: string;
    createdAt: Date;
    expiresAt: Date;
    familyStartedAt: Date;
    usedAt: Date | null;
    parentId: string | null;
    revokedAt: Date | null;
    revokedReason: RefreshRevocationReason | null;
    accessTokenId: string;
    accessExpiresAt: Date;
}

export interface NewRefreshSession {
    id: string;
    familyId: string;
    userId: string;
    tokenHash: string;
    accessTokenId: string;
    accessExpiresAt: Date;
}

export type RotationInput = Pick<NewRefreshSession, "id" | "tokenHash" | "accessTokenId" | "accessExpiresAt">;

const HASH_PATTERN = /^[0-9a-f]{64}$/;

function expiryOf(now: Date, familyStartedAt: Date, lifetimes: RefreshLifetimes): Date {
    return new Date(Math.min(now.getTime() + lifetimes.idleTtlMs, familyStartedAt.getTime() + lifetimes.absoluteTtlMs));
}

export class RefreshSession {
    private constructor(private readonly props: RefreshSessionProps) {}

    static open(input: NewRefreshSession, lifetimes: RefreshLifetimes, now: Date): RefreshSession {
        return RefreshSession.restore({
            ...input,
            createdAt: now,
            expiresAt: expiryOf(now, now, lifetimes),
            familyStartedAt: now,
            usedAt: null,
            parentId: null,
            revokedAt: null,
            revokedReason: null,
        });
    }

    static restore(props: RefreshSessionProps): RefreshSession {
        if (!HASH_PATTERN.test(props.tokenHash)) throw new DomainValidationError("invalid refresh token hash");
        if (props.expiresAt.getTime() <= props.createdAt.getTime()) {
            throw new DomainValidationError("refresh session must expire after it is created");
        }
        return new RefreshSession({ ...props });
    }

    get id(): string {
        return this.props.id;
    }
    get familyId(): string {
        return this.props.familyId;
    }
    get userId(): string {
        return this.props.userId;
    }
    get tokenHash(): string {
        return this.props.tokenHash;
    }
    get createdAt(): Date {
        return this.props.createdAt;
    }
    get expiresAt(): Date {
        return this.props.expiresAt;
    }
    get familyStartedAt(): Date {
        return this.props.familyStartedAt;
    }
    get usedAt(): Date | null {
        return this.props.usedAt;
    }
    get parentId(): string | null {
        return this.props.parentId;
    }
    get revokedAt(): Date | null {
        return this.props.revokedAt;
    }
    get revokedReason(): RefreshRevocationReason | null {
        return this.props.revokedReason;
    }
    get accessTokenId(): string {
        return this.props.accessTokenId;
    }
    get accessExpiresAt(): Date {
        return this.props.accessExpiresAt;
    }

    isExpired(now: Date): boolean {
        return this.props.expiresAt.getTime() <= now.getTime();
    }

    isUsed(): boolean {
        return this.props.usedAt !== null;
    }

    isRevoked(): boolean {
        return this.props.revokedAt !== null;
    }

    withinGrace(now: Date, graceMs: number): boolean {
        return this.props.usedAt !== null && now.getTime() - this.props.usedAt.getTime() <= graceMs;
    }

    consume(now: Date): RefreshSession {
        return new RefreshSession({ ...this.props, usedAt: now });
    }

    rotate(
        next: RotationInput,
        lifetimes: RefreshLifetimes,
        now: Date,
    ): { consumed: RefreshSession; child: RefreshSession } {
        const consumed = this.consume(now);
        const child = RefreshSession.restore({
            ...next,
            familyId: this.props.familyId,
            userId: this.props.userId,
            createdAt: now,
            expiresAt: expiryOf(now, this.props.familyStartedAt, lifetimes),
            familyStartedAt: this.props.familyStartedAt,
            usedAt: null,
            parentId: this.props.id,
            revokedAt: null,
            revokedReason: null,
        });
        return { consumed, child };
    }

    revoke(reason: RefreshRevocationReason, now: Date): RefreshSession {
        if (this.props.revokedAt !== null) return this;
        return new RefreshSession({ ...this.props, revokedAt: now, revokedReason: reason });
    }
}
