import type { CivilDate } from "../civil-date.js";
import { DisputeResolution, HouseholdDebtStatus } from "../enums.js";
import {
    BusinessConflictError,
    DisputeAlreadyResolvedError,
    DomainValidationError,
    HouseholdDebtPaymentExceedsBalanceError,
    InvalidHouseholdDebtTransitionError,
} from "../errors.js";
import { assertTransition } from "../household-debt-state-machine.js";
import { validConcept } from "./personal-debt.js";

export const HOUSEHOLD_DEBT_NOTES_MAX_LENGTH = 500;
export const DISPUTE_REASON_MAX_LENGTH = 500;

export type DisputeAction = "KEEP" | "CANCEL";

export interface HouseholdDebtProps {
    id: string;
    groupId: string;
    expenseId: string;
    creditorUserId: string;
    debtorUserId: string;
    createdBy: string;
    concept: string;
    notes: string | null;
    amountInCents: number;
    collectedInCents: number;
    status: HouseholdDebtStatus;
    disputeReason: string | null;
    disputedAt: Date | null;
    disputeResolution: DisputeResolution | null;
    dueDate: CivilDate | null;
    idempotencyKey: string | null;
    fingerprint: string | null;
    settledAt: Date | null;
    cancelledAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function validAmount(amount: number): number {
    if (!Number.isSafeInteger(amount) || amount < 1) {
        throw new DomainValidationError("debt amount must be a positive integer number of cents");
    }
    return amount;
}

function validNotes(raw: string | null | undefined): string | null {
    const notes = raw?.trim() ?? "";
    if (notes.length > HOUSEHOLD_DEBT_NOTES_MAX_LENGTH) throw new DomainValidationError("debt notes are too long");
    return notes === "" ? null : notes;
}

function validReason(raw: string): string {
    const reason = raw.trim();
    if (reason.length < 1 || reason.length > DISPUTE_REASON_MAX_LENGTH) {
        throw new DomainValidationError("dispute reason must have between 1 and 500 characters");
    }
    return reason;
}

export class HouseholdDebt {
    private constructor(private readonly props: HouseholdDebtProps) {}

    static create(input: {
        id: string;
        groupId: string;
        expenseId: string;
        creditorUserId: string;
        debtorUserId: string;
        createdBy: string;
        concept: string;
        notes?: string | null;
        amountInCents: number;
        dueDate?: CivilDate | null;
        idempotencyKey?: string | null;
        fingerprint?: string | null;
        now?: Date;
    }): HouseholdDebt {
        const creditorUserId = input.creditorUserId.toLowerCase();
        const debtorUserId = input.debtorUserId.toLowerCase();
        if (creditorUserId === debtorUserId) {
            throw new DomainValidationError("creditor and debtor must be different users");
        }
        const now = input.now ?? new Date();
        return new HouseholdDebt({
            id: input.id,
            groupId: input.groupId.toLowerCase(),
            expenseId: input.expenseId.toLowerCase(),
            creditorUserId,
            debtorUserId,
            createdBy: input.createdBy.toLowerCase(),
            concept: validConcept(input.concept),
            notes: validNotes(input.notes),
            amountInCents: validAmount(input.amountInCents),
            collectedInCents: 0,
            status: HouseholdDebtStatus.ACTIVE,
            disputeReason: null,
            disputedAt: null,
            disputeResolution: null,
            dueDate: input.dueDate ?? null,
            idempotencyKey: input.idempotencyKey ?? null,
            fingerprint: input.fingerprint ?? null,
            settledAt: null,
            cancelledAt: null,
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: HouseholdDebtProps): HouseholdDebt {
        validAmount(props.amountInCents);
        if (props.creditorUserId === props.debtorUserId) {
            throw new DomainValidationError("creditor and debtor must be different users");
        }
        if (props.collectedInCents < 0 || props.collectedInCents > props.amountInCents) {
            throw new DomainValidationError("collected amount must be between zero and the debt amount");
        }
        const full = props.collectedInCents === props.amountInCents;
        if ((props.status === HouseholdDebtStatus.SETTLED) !== full) {
            throw new DomainValidationError("debt status does not match its collected amount");
        }
        if ((props.status === HouseholdDebtStatus.DISPUTED) !== (props.disputeResolution === DisputeResolution.OPEN)) {
            throw new DomainValidationError("debt status does not match its dispute");
        }
        return new HouseholdDebt(props);
    }

    get id(): string {
        return this.props.id;
    }
    get groupId(): string {
        return this.props.groupId;
    }
    get expenseId(): string {
        return this.props.expenseId;
    }
    get creditorUserId(): string {
        return this.props.creditorUserId;
    }
    get debtorUserId(): string {
        return this.props.debtorUserId;
    }
    get createdBy(): string {
        return this.props.createdBy;
    }
    get concept(): string {
        return this.props.concept;
    }
    get notes(): string | null {
        return this.props.notes;
    }
    get amountInCents(): number {
        return this.props.amountInCents;
    }
    get collectedInCents(): number {
        return this.props.collectedInCents;
    }
    get remainingInCents(): number {
        return this.props.amountInCents - this.props.collectedInCents;
    }
    get status(): HouseholdDebtStatus {
        return this.props.status;
    }
    get disputeReason(): string | null {
        return this.props.disputeReason;
    }
    get disputedAt(): Date | null {
        return this.props.disputedAt;
    }
    get disputeResolution(): DisputeResolution | null {
        return this.props.disputeResolution;
    }
    get dueDate(): CivilDate | null {
        return this.props.dueDate;
    }
    get idempotencyKey(): string | null {
        return this.props.idempotencyKey;
    }
    get fingerprint(): string | null {
        return this.props.fingerprint;
    }
    get settledAt(): Date | null {
        return this.props.settledAt;
    }
    get cancelledAt(): Date | null {
        return this.props.cancelledAt;
    }
    get createdAt(): Date {
        return this.props.createdAt;
    }
    get updatedAt(): Date {
        return this.props.updatedAt;
    }
    get isActive(): boolean {
        return this.props.status === HouseholdDebtStatus.ACTIVE;
    }
    get isOpen(): boolean {
        return this.isActive || this.props.status === HouseholdDebtStatus.DISPUTED;
    }

    withDueDate(dueDate: CivilDate | null, at: Date): HouseholdDebt {
        if (!this.isOpen) throw new BusinessConflictError("the debt no longer has a due date to change");
        return new HouseholdDebt({ ...this.props, dueDate, updatedAt: at });
    }

    applyCollection(amountInCents: number, at: Date): HouseholdDebt {
        if (!this.isActive) throw new BusinessConflictError("the debt does not accept collections");
        validAmount(amountInCents);
        if (amountInCents > this.remainingInCents) {
            throw new HouseholdDebtPaymentExceedsBalanceError("the collection exceeds the remaining balance");
        }
        const collectedInCents = this.props.collectedInCents + amountInCents;
        if (!Number.isSafeInteger(collectedInCents)) throw new DomainValidationError("collected amount is too large");
        if (collectedInCents < this.props.amountInCents) {
            return new HouseholdDebt({ ...this.props, collectedInCents, updatedAt: at });
        }
        assertTransition(this.props.status, HouseholdDebtStatus.SETTLED, "system");
        return new HouseholdDebt({
            ...this.props,
            collectedInCents,
            status: HouseholdDebtStatus.SETTLED,
            settledAt: at,
            updatedAt: at,
        });
    }

    dispute(reason: string, at: Date): HouseholdDebt {
        assertTransition(this.props.status, HouseholdDebtStatus.DISPUTED, "debtor");
        if (this.props.disputeResolution === DisputeResolution.KEPT) {
            throw new DisputeAlreadyResolvedError("a kept debt cannot be disputed again");
        }
        return new HouseholdDebt({
            ...this.props,
            status: HouseholdDebtStatus.DISPUTED,
            disputeReason: validReason(reason),
            disputedAt: at,
            disputeResolution: DisputeResolution.OPEN,
            updatedAt: at,
        });
    }

    withdrawDispute(at: Date): HouseholdDebt {
        assertTransition(this.props.status, HouseholdDebtStatus.ACTIVE, "debtor");
        return new HouseholdDebt({
            ...this.props,
            status: HouseholdDebtStatus.ACTIVE,
            disputeResolution: DisputeResolution.WITHDRAWN,
            updatedAt: at,
        });
    }

    resolveDispute(action: DisputeAction, at: Date): HouseholdDebt {
        if (this.props.status !== HouseholdDebtStatus.DISPUTED) {
            throw new InvalidHouseholdDebtTransitionError("the debt is not in dispute");
        }
        if (action === "CANCEL") return this.cancel(at);
        assertTransition(this.props.status, HouseholdDebtStatus.ACTIVE, "creditor");
        return new HouseholdDebt({
            ...this.props,
            status: HouseholdDebtStatus.ACTIVE,
            disputeResolution: DisputeResolution.KEPT,
            updatedAt: at,
        });
    }

    // Una deuda anulada ya no tiene nada que disputar: el motivo se limpia junto con la disputa.
    cancel(at: Date): HouseholdDebt {
        assertTransition(this.props.status, HouseholdDebtStatus.CANCELLED, "creditor");
        if (this.props.collectedInCents > 0) {
            throw new BusinessConflictError("a debt with collections cannot be cancelled");
        }
        return new HouseholdDebt({
            ...this.props,
            status: HouseholdDebtStatus.CANCELLED,
            disputeReason: null,
            disputedAt: null,
            disputeResolution: null,
            cancelledAt: at,
            updatedAt: at,
        });
    }

    toProps(): HouseholdDebtProps {
        return { ...this.props };
    }
}
