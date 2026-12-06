import { SettlementStatus } from "../enums.js";
import { DomainValidationError, InvalidExpenseError } from "../errors.js";
import { assertActive, latest, optionalText, validDate, validDeletionTime } from "../text.js";
import type { Money } from "../value-objects/money.js";
import { assertTransition } from "../settlement-state-machine.js";
import { positiveAmount } from "./expense.js";

export interface SettlementPaymentProps {
    id: string;
    groupId: string;
    fromUserId: string;
    toUserId: string;
    amount: Money;
    status: SettlementStatus;
    notes: string | null;
    paidAt: Date | null;
    verifiedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    deletedAt: Date | null;
}

export interface SettlementChanges {
    notes?: string | null;
    amountInCents?: number;
    paidAt?: Date | null;
    verifiedAt?: Date | null;
    status?: SettlementStatus;
}

function checkedParties(props: { fromUserId: string; toUserId: string }): void {
    if (props.fromUserId === props.toUserId) {
        throw new InvalidExpenseError("a settlement needs two different users");
    }
}

function checkedVerification(paidAt: Date | null, verifiedAt: Date | null): void {
    if (verifiedAt !== null && paidAt === null) {
        throw new InvalidExpenseError("a settlement cannot be verified before it is paid");
    }
}

function checkedStatus(status: SettlementStatus): SettlementStatus {
    if (!Object.values(SettlementStatus).includes(status)) {
        throw new DomainValidationError(`invalid settlement status ${status}`);
    }
    return status;
}

export class SettlementPayment {
    readonly id: string;
    readonly groupId: string;
    readonly fromUserId: string;
    readonly toUserId: string;
    readonly amount: Money;
    readonly status: SettlementStatus;
    readonly notes: string | null;
    readonly paidAt: Date | null;
    readonly verifiedAt: Date | null;
    readonly createdAt: Date;
    readonly updatedAt: Date;
    readonly deletedAt: Date | null;

    private constructor(props: SettlementPaymentProps) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.fromUserId = props.fromUserId;
        this.toUserId = props.toUserId;
        this.amount = props.amount;
        this.status = props.status;
        this.notes = props.notes;
        this.paidAt = props.paidAt;
        this.verifiedAt = props.verifiedAt;
        this.createdAt = props.createdAt;
        this.updatedAt = props.updatedAt;
        this.deletedAt = props.deletedAt;
    }

    isDeleted(): boolean {
        return this.deletedAt !== null;
    }

    toProps(): SettlementPaymentProps {
        return {
            id: this.id,
            groupId: this.groupId,
            fromUserId: this.fromUserId,
            toUserId: this.toUserId,
            amount: this.amount,
            status: this.status,
            notes: this.notes,
            paidAt: this.paidAt,
            verifiedAt: this.verifiedAt,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
            deletedAt: this.deletedAt,
        };
    }

    with(changes: SettlementChanges): SettlementPayment {
        assertActive(this.deletedAt);
        const paidAt = changes.paidAt === undefined ? this.paidAt : optionalDate(changes.paidAt, "paidAt");
        const verifiedAt =
            changes.verifiedAt === undefined ? this.verifiedAt : optionalDate(changes.verifiedAt, "verifiedAt");
        checkedVerification(paidAt, verifiedAt);
        return new SettlementPayment({
            ...this.toProps(),
            notes: changes.notes === undefined ? this.notes : optionalText(changes.notes),
            amount: changes.amountInCents === undefined ? this.amount : positiveAmount(changes.amountInCents, "amount"),
            status: changes.status === undefined ? this.status : checkedStatus(changes.status),
            paidAt,
            verifiedAt,
            updatedAt: latest(this.createdAt),
        });
    }

    transitionTo(target: SettlementStatus, at: Date): SettlementPayment {
        assertTransition(this.status, target);
        return this.with({ status: target, ...transitionDates(this, target, at) });
    }

    softDeleted(at: Date): SettlementPayment {
        const deletedAt = validDeletionTime(at, this.createdAt, this.deletedAt);
        return new SettlementPayment({ ...this.toProps(), updatedAt: deletedAt, deletedAt });
    }

    static create(props: {
        id: string;
        groupId: string;
        fromUserId: string;
        toUserId: string;
        amountInCents: number;
        notes?: string | null;
    }): SettlementPayment {
        checkedParties(props);
        const createdAt = new Date();
        return new SettlementPayment({
            id: props.id,
            groupId: props.groupId,
            fromUserId: props.fromUserId,
            toUserId: props.toUserId,
            amount: positiveAmount(props.amountInCents, "settlement amount"),
            status: SettlementStatus.CALCULATED_PENDING,
            notes: optionalText(props.notes),
            paidAt: null,
            verifiedAt: null,
            createdAt,
            updatedAt: createdAt,
            deletedAt: null,
        });
    }

    static restore(props: SettlementPaymentProps): SettlementPayment {
        checkedParties(props);
        checkedVerification(props.paidAt, props.verifiedAt);
        return new SettlementPayment(props);
    }
}

function transitionDates(
    current: SettlementPayment,
    target: SettlementStatus,
    at: Date,
): Pick<SettlementChanges, "paidAt" | "verifiedAt"> {
    switch (target) {
        case SettlementStatus.PAID_UNDER_REVIEW:
            return { paidAt: at };
        case SettlementStatus.VERIFIED_SETTLED:
            return { verifiedAt: at };
        case SettlementStatus.CALCULATED_PENDING:
            return { paidAt: null, verifiedAt: null };
        case SettlementStatus.CANCELLED:
            return { paidAt: current.paidAt, verifiedAt: null };
        default:
            return {};
    }
}

function optionalDate(value: Date | null, label: string): Date | null {
    return value === null ? null : validDate(value, label);
}
