import { DomainValidationError } from "../errors.js";

export const COLLECTION_NOTE_MAX_LENGTH = 500;

export interface DebtCollectionProps {
    id: string;
    debtId: string;
    amountInCents: number;
    accountId: string;
    note: string | null;
    idempotencyKey: string | null;
    fingerprint: string | null;
    createdAt: Date;
}

export class DebtCollection {
    private constructor(private readonly props: DebtCollectionProps) {}

    static create(input: {
        id: string;
        debtId: string;
        amountInCents: number;
        accountId: string;
        note?: string | null;
        idempotencyKey?: string | null;
        fingerprint?: string | null;
        now?: Date;
    }): DebtCollection {
        if (!Number.isSafeInteger(input.amountInCents) || input.amountInCents < 1) {
            throw new DomainValidationError("collection amount must be a positive integer number of cents");
        }
        const note = input.note?.trim() ?? null;
        if (note !== null && note.length > COLLECTION_NOTE_MAX_LENGTH) {
            throw new DomainValidationError("collection note is too long");
        }
        return new DebtCollection({
            id: input.id,
            debtId: input.debtId,
            amountInCents: input.amountInCents,
            accountId: input.accountId,
            note: note === "" ? null : note,
            idempotencyKey: input.idempotencyKey ?? null,
            fingerprint: input.fingerprint ?? null,
            createdAt: input.now ?? new Date(),
        });
    }

    static restore(props: DebtCollectionProps): DebtCollection {
        if (props.amountInCents < 1) throw new DomainValidationError("collection amount must be positive");
        return new DebtCollection(props);
    }

    get id(): string {
        return this.props.id;
    }
    get debtId(): string {
        return this.props.debtId;
    }
    get amountInCents(): number {
        return this.props.amountInCents;
    }
    get accountId(): string {
        return this.props.accountId;
    }
    get note(): string | null {
        return this.props.note;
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

    toProps(): DebtCollectionProps {
        return { ...this.props };
    }
}
