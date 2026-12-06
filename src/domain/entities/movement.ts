import { Money } from "../value-objects/money.js";
import { MovementCategory, MovementType } from "../enums.js";
import { DomainValidationError, InvalidMovementAmountError, InvalidTransferError } from "../errors.js";

export class Movement {
    readonly id: string;
    readonly accountId: string;
    readonly destinationAccountId: string | null; // solo TRANSFER: cuenta que recibe el dinero
    readonly type: MovementType;
    readonly amount: Money;
    readonly category: MovementCategory | null;
    readonly description: string;
    readonly date: Date;
    readonly createdAt: Date;
    readonly installmentPurchaseId: string | null;
    readonly installmentNumber: number | null;
    // Salida de un préstamo de efectivo: es un EXPENSE sin categoría que no cuenta como gasto propio.
    readonly isCashLoan: boolean;
    // Solo INCOME: el cobro de deuda personal que lo originó.
    readonly debtCollectionId: string | null;

    private constructor(props: {
        id: string;
        accountId: string;
        destinationAccountId: string | null;
        type: MovementType;
        amount: Money;
        category: MovementCategory | null;
        description: string;
        date: Date;
        createdAt: Date;
        installmentPurchaseId: string | null;
        installmentNumber: number | null;
        isCashLoan: boolean;
        debtCollectionId: string | null;
    }) {
        this.id = props.id;
        this.accountId = props.accountId;
        this.destinationAccountId = props.destinationAccountId;
        this.type = props.type;
        this.amount = props.amount;
        this.category = props.category;
        this.description = props.description;
        this.date = props.date;
        this.createdAt = props.createdAt;
        this.installmentPurchaseId = props.installmentPurchaseId;
        this.installmentNumber = props.installmentNumber;
        this.isCashLoan = props.isCashLoan;
        this.debtCollectionId = props.debtCollectionId;
    }

    static create(props: {
        id: string;
        accountId: string;
        destinationAccountId?: string | null;
        type: MovementType;
        amountInCents: number;
        category?: MovementCategory | null;
        description: string;
        date?: Date;
        createdAt?: Date;
        installmentPurchaseId?: string | null;
        installmentNumber?: number | null;
        isCashLoan?: boolean;
        debtCollectionId?: string | null;
    }): Movement {
        if (props.amountInCents <= 0) {
            throw new InvalidMovementAmountError("movement amount must be greater than zero");
        }

        if (props.category != null && !Object.values(MovementCategory).includes(props.category)) {
            throw new DomainValidationError(`invalid movement category ${props.category}`);
        }

        const installmentNumber = props.installmentNumber ?? null;
        if (installmentNumber !== null && (!Number.isInteger(installmentNumber) || installmentNumber < 1)) {
            throw new DomainValidationError("installmentNumber must be a positive integer");
        }
        if (installmentNumber !== null && !props.installmentPurchaseId) {
            throw new DomainValidationError("installmentNumber requires an installment purchase");
        }

        const isCashLoan = props.isCashLoan ?? false;
        if (
            isCashLoan &&
            (props.type !== MovementType.EXPENSE || props.category != null || props.installmentPurchaseId)
        ) {
            throw new DomainValidationError("a cash loan outflow must be an uncategorized expense");
        }
        const debtCollectionId = props.debtCollectionId ?? null;
        if (debtCollectionId !== null && (props.type !== MovementType.INCOME || isCashLoan)) {
            throw new DomainValidationError("only an income can come from a debt collection");
        }

        const destinationAccountId = props.destinationAccountId ?? null;
        if (props.type === MovementType.TRANSFER) {
            if (destinationAccountId === null) {
                throw new InvalidTransferError("a transfer requires a destination account");
            }
            if (destinationAccountId === props.accountId) {
                throw new InvalidTransferError("source and destination accounts must be different");
            }
            if (props.category != null) {
                throw new InvalidTransferError("a transfer cannot have a category");
            }
        } else if (destinationAccountId !== null) {
            throw new InvalidTransferError("only transfers can have a destination account");
        }

        return new Movement({
            id: props.id,
            accountId: props.accountId,
            destinationAccountId,
            type: props.type,
            amount: Money.fromCents(props.amountInCents),
            category: props.category ?? null,
            description: props.description,
            date: props.date ?? new Date(),
            createdAt: props.createdAt ?? new Date(),
            installmentPurchaseId: props.installmentPurchaseId ?? null,
            installmentNumber,
            isCashLoan,
            debtCollectionId,
        });
    }

    static restore(props: {
        id: string;
        accountId: string;
        destinationAccountId: string | null;
        type: MovementType;
        amount: Money;
        category: MovementCategory | null;
        description: string;
        date: Date;
        createdAt: Date;
        installmentPurchaseId: string | null;
        installmentNumber?: number | null;
        isCashLoan?: boolean;
        debtCollectionId?: string | null;
    }): Movement {
        return new Movement({
            ...props,
            installmentNumber: props.installmentNumber ?? null,
            isCashLoan: props.isCashLoan ?? false,
            debtCollectionId: props.debtCollectionId ?? null,
        });
    }

    static oppositeType(type: MovementType): MovementType {
        return type === MovementType.EXPENSE ? MovementType.INCOME : MovementType.EXPENSE;
    }
}
