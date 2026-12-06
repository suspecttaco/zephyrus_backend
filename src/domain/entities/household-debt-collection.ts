import { DomainValidationError } from "../errors.js";

export interface HouseholdDebtCollectionProps {
    id: string;
    debtId: string;
    groupId: string;
    amountInCents: number;
    remainingAfterInCents: number;
    collectedBy: string;
    idempotencyKey: string | null;
    fingerprint: string | null;
    createdAt: Date;
}

export class HouseholdDebtCollection {
    private constructor(private readonly props: HouseholdDebtCollectionProps) {}

    static create(
        input: Omit<HouseholdDebtCollectionProps, "createdAt" | "idempotencyKey" | "fingerprint"> & {
            idempotencyKey?: string | null;
            fingerprint?: string | null;
            now?: Date;
        },
    ): HouseholdDebtCollection {
        return HouseholdDebtCollection.restore({
            ...input,
            collectedBy: input.collectedBy.toLowerCase(),
            idempotencyKey: input.idempotencyKey ?? null,
            fingerprint: input.fingerprint ?? null,
            createdAt: input.now ?? new Date(),
        });
    }

    static restore(props: HouseholdDebtCollectionProps): HouseholdDebtCollection {
        if (!Number.isSafeInteger(props.amountInCents) || props.amountInCents < 1) {
            throw new DomainValidationError("collection amount must be a positive integer number of cents");
        }
        if (!Number.isSafeInteger(props.remainingAfterInCents) || props.remainingAfterInCents < 0) {
            throw new DomainValidationError("remaining balance cannot be negative");
        }
        return new HouseholdDebtCollection(props);
    }

    get id(): string {
        return this.props.id;
    }
    get debtId(): string {
        return this.props.debtId;
    }
    get groupId(): string {
        return this.props.groupId;
    }
    get amountInCents(): number {
        return this.props.amountInCents;
    }
    get remainingAfterInCents(): number {
        return this.props.remainingAfterInCents;
    }
    get collectedBy(): string {
        return this.props.collectedBy;
    }
    get idempotencyKey(): string | null {
        return this.props.idempotencyKey;
    }
    get fingerprint(): string | null {
        return this.props.fingerprint;
    }
    get createdAt(): Date {
        return this.props.createdAt;
    }

    toProps(): HouseholdDebtCollectionProps {
        return { ...this.props };
    }
}
