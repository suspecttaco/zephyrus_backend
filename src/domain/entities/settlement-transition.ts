import { SettlementStatus } from "../enums.js";
import { DomainValidationError } from "../errors.js";
import { optionalText, requiredText, validDate } from "../text.js";

export interface SettlementTransitionProps {
    id: string;
    settlementId: string;
    fromStatus: SettlementStatus | null;
    toStatus: SettlementStatus;
    actorUserId: string;
    notes: string | null;
    createdAt: Date;
}

function checkedStatus(status: SettlementStatus): SettlementStatus {
    if (!Object.values(SettlementStatus).includes(status)) {
        throw new DomainValidationError(`invalid settlement status ${status}`);
    }
    return status;
}

export class SettlementTransition {
    readonly id: string;
    readonly settlementId: string;
    readonly fromStatus: SettlementStatus | null;
    readonly toStatus: SettlementStatus;
    readonly actorUserId: string;
    readonly notes: string | null;
    readonly createdAt: Date;

    private constructor(props: SettlementTransitionProps) {
        this.id = props.id;
        this.settlementId = props.settlementId;
        this.fromStatus = props.fromStatus;
        this.toStatus = props.toStatus;
        this.actorUserId = props.actorUserId;
        this.notes = props.notes;
        this.createdAt = props.createdAt;
    }

    toProps(): SettlementTransitionProps {
        return {
            id: this.id,
            settlementId: this.settlementId,
            fromStatus: this.fromStatus,
            toStatus: this.toStatus,
            actorUserId: this.actorUserId,
            notes: this.notes,
            createdAt: this.createdAt,
        };
    }

    static restore(props: SettlementTransitionProps): SettlementTransition {
        const toStatus = checkedStatus(props.toStatus);
        const fromStatus = props.fromStatus === null ? null : checkedStatus(props.fromStatus);
        if (fromStatus === toStatus) {
            throw new DomainValidationError("a history entry must change the status");
        }
        return new SettlementTransition({
            id: requiredText(props.id, "history entry id"),
            settlementId: requiredText(props.settlementId, "settlement id"),
            fromStatus,
            toStatus,
            actorUserId: requiredText(props.actorUserId, "actor"),
            notes: optionalText(props.notes),
            createdAt: validDate(props.createdAt, "createdAt"),
        });
    }

    static create(props: Omit<SettlementTransitionProps, "createdAt" | "notes"> & { notes?: string | null }) {
        return SettlementTransition.restore({ ...props, notes: props.notes ?? null, createdAt: new Date() });
    }
}
