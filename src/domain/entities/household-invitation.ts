import { GroupRole } from "../enums.js";

export const HOUSEHOLD_INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Administrar un hogar nunca se concede por invitación: se nombra después, con la persona a la vista.
export const INVITATION_ROLES = [GroupRole.MEMBER, GroupRole.READER] as const;
export type InvitationRole = (typeof INVITATION_ROLES)[number];

export interface HouseholdInvitationProps {
    id: string;
    groupId: string;
    createdBy: string;
    role: InvitationRole;
    codeHash: string;
    createdAt: Date;
    expiresAt: Date;
    usedAt: Date | null;
    usedBy: string | null;
    revokedAt: Date | null;
}

export class HouseholdInvitation {
    readonly id: string;
    readonly groupId: string;
    readonly createdBy: string;
    readonly role: InvitationRole;
    readonly codeHash: string;
    readonly createdAt: Date;
    readonly expiresAt: Date;
    readonly usedAt: Date | null;
    readonly usedBy: string | null;
    readonly revokedAt: Date | null;

    private constructor(props: HouseholdInvitationProps) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.createdBy = props.createdBy;
        this.role = props.role;
        this.codeHash = props.codeHash;
        this.createdAt = props.createdAt;
        this.expiresAt = props.expiresAt;
        this.usedAt = props.usedAt;
        this.usedBy = props.usedBy;
        this.revokedAt = props.revokedAt;
    }

    static issue(props: {
        id: string;
        groupId: string;
        createdBy: string;
        role: InvitationRole;
        codeHash: string;
        now: Date;
    }): HouseholdInvitation {
        const { now, ...rest } = props;
        return new HouseholdInvitation({
            ...rest,
            createdAt: now,
            expiresAt: new Date(now.getTime() + HOUSEHOLD_INVITATION_TTL_MS),
            usedAt: null,
            usedBy: null,
            revokedAt: null,
        });
    }

    static restore(props: HouseholdInvitationProps): HouseholdInvitation {
        return new HouseholdInvitation(props);
    }

    isPending(now: Date): boolean {
        return this.usedAt === null && this.revokedAt === null && this.expiresAt > now;
    }

    use(userId: string, now: Date): HouseholdInvitation {
        return new HouseholdInvitation({ ...this.toProps(), usedAt: now, usedBy: userId });
    }

    revoke(now: Date): HouseholdInvitation {
        return new HouseholdInvitation({ ...this.toProps(), revokedAt: now });
    }

    toProps(): HouseholdInvitationProps {
        return {
            id: this.id,
            groupId: this.groupId,
            createdBy: this.createdBy,
            role: this.role,
            codeHash: this.codeHash,
            createdAt: this.createdAt,
            expiresAt: this.expiresAt,
            usedAt: this.usedAt,
            usedBy: this.usedBy,
            revokedAt: this.revokedAt,
        };
    }
}
