import type { CivilDate } from "../civil-date.js";
import { Money } from "../value-objects/money.js";
import { isPersonalCategoryKey } from "../category-list.js";
import { MovementType } from "../enums.js";
import { DomainValidationError, InvalidMovementAmountError, InvalidTransferError } from "../errors.js";

export class Movement {
    readonly id: string;
    readonly accountId: string;
    readonly destinationAccountId: string | null; // solo TRANSFER: cuenta que recibe el dinero
    readonly type: MovementType;
    readonly amount: Money;
    readonly category: string | null;
    readonly description: string;
    readonly date: Date;
    readonly createdAt: Date;
    readonly installmentPurchaseId: string | null;
    readonly installmentNumber: number | null;
    // Salida de un préstamo de efectivo: es un EXPENSE sin categoría que no cuenta como gasto propio.
    readonly isCashLoan: boolean;
    // Solo INCOME: el cobro de deuda personal que lo originó.
    readonly debtCollectionId: string | null;
    // Día civil en que el banco asienta el cargo; nulo = el mismo día de `date`.
    readonly postedDate: CivilDate | null;
    // Solo EXPENSE: el pago recurrente confirmado y la ocurrencia del calendario que cubre.
    readonly recurringPaymentId: string | null;
    readonly occurrenceDate: CivilDate | null;
    // Cargo anterior a la carga al abrir el ciclo: sigue contando en el estado que cerró en su fecha.
    readonly billedAtCutOff: boolean;

    private constructor(props: {
        id: string;
        accountId: string;
        destinationAccountId: string | null;
        type: MovementType;
        amount: Money;
        category: string | null;
        description: string;
        date: Date;
        createdAt: Date;
        installmentPurchaseId: string | null;
        installmentNumber: number | null;
        isCashLoan: boolean;
        debtCollectionId: string | null;
        postedDate: CivilDate | null;
        recurringPaymentId: string | null;
        occurrenceDate: CivilDate | null;
        billedAtCutOff: boolean;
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
        this.postedDate = props.postedDate;
        this.recurringPaymentId = props.recurringPaymentId;
        this.occurrenceDate = props.occurrenceDate;
        this.billedAtCutOff = props.billedAtCutOff;
    }

    static create(props: {
        id: string;
        accountId: string;
        destinationAccountId?: string | null;
        type: MovementType;
        amountInCents: number;
        category?: string | null;
        description: string;
        date?: Date;
        createdAt?: Date;
        installmentPurchaseId?: string | null;
        installmentNumber?: number | null;
        isCashLoan?: boolean;
        debtCollectionId?: string | null;
        postedDate?: CivilDate | null;
        recurringPaymentId?: string | null;
        occurrenceDate?: CivilDate | null;
    }): Movement {
        if (props.amountInCents <= 0) {
            throw new InvalidMovementAmountError("movement amount must be greater than zero");
        }

        if (props.category != null && !isPersonalCategoryKey(props.category)) {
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

        const postedDate = props.postedDate ?? null;
        if (postedDate !== null && props.type === MovementType.TRANSFER) {
            throw new DomainValidationError("a transfer cannot have a posted date");
        }
        const recurringPaymentId = props.recurringPaymentId ?? null;
        const occurrenceDate = props.occurrenceDate ?? null;
        if ((recurringPaymentId === null) !== (occurrenceDate === null)) {
            throw new DomainValidationError("recurringPaymentId and occurrenceDate must come together");
        }
        if (recurringPaymentId !== null && props.type !== MovementType.EXPENSE) {
            throw new DomainValidationError("only an expense can come from a recurring payment");
        }

        const destinationAccountId = props.destinationAccountId ?? null;
        if (props.type === MovementType.TRANSFER) {
            if (destinationAccountId === null) {
                throw new InvalidTransferError("a transfer requires a destination account", "destinationAccountId");
            }
            if (destinationAccountId === props.accountId) {
                throw new InvalidTransferError(
                    "source and destination accounts must be different",
                    "destinationAccountId",
                );
            }
            if (props.category != null) {
                throw new InvalidTransferError("a transfer cannot have a category", "category");
            }
        } else if (destinationAccountId !== null) {
            throw new InvalidTransferError("only transfers can have a destination account", "destinationAccountId");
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
            postedDate,
            recurringPaymentId,
            occurrenceDate,
            billedAtCutOff: false,
        });
    }

    static restore(props: {
        id: string;
        accountId: string;
        destinationAccountId: string | null;
        type: MovementType;
        amount: Money;
        category: string | null;
        description: string;
        date: Date;
        createdAt: Date;
        installmentPurchaseId: string | null;
        installmentNumber?: number | null;
        isCashLoan?: boolean;
        debtCollectionId?: string | null;
        postedDate?: CivilDate | null;
        recurringPaymentId?: string | null;
        occurrenceDate?: CivilDate | null;
        billedAtCutOff?: boolean;
    }): Movement {
        return new Movement({
            ...props,
            billedAtCutOff: props.billedAtCutOff ?? false,
            postedDate: props.postedDate ?? null,
            recurringPaymentId: props.recurringPaymentId ?? null,
            occurrenceDate: props.occurrenceDate ?? null,
            installmentNumber: props.installmentNumber ?? null,
            isCashLoan: props.isCashLoan ?? false,
            debtCollectionId: props.debtCollectionId ?? null,
        });
    }

    withoutRecurringLink(): Movement {
        return new Movement({
            id: this.id,
            accountId: this.accountId,
            destinationAccountId: this.destinationAccountId,
            type: this.type,
            amount: this.amount,
            category: this.category,
            description: this.description,
            date: this.date,
            createdAt: this.createdAt,
            installmentPurchaseId: this.installmentPurchaseId,
            installmentNumber: this.installmentNumber,
            isCashLoan: this.isCashLoan,
            debtCollectionId: this.debtCollectionId,
            postedDate: this.postedDate,
            recurringPaymentId: null,
            occurrenceDate: null,
            billedAtCutOff: this.billedAtCutOff,
        });
    }

    // Fecha calculada con la regla vigente: un cargo histórico deja de contar en el estado que cerró en su fecha vieja.
    rescheduled(date: Date, installmentNumber: number): Movement {
        return new Movement({
            id: this.id,
            accountId: this.accountId,
            destinationAccountId: this.destinationAccountId,
            type: this.type,
            amount: this.amount,
            category: this.category,
            description: this.description,
            date,
            createdAt: this.createdAt,
            installmentPurchaseId: this.installmentPurchaseId,
            installmentNumber,
            isCashLoan: this.isCashLoan,
            debtCollectionId: this.debtCollectionId,
            postedDate: this.postedDate,
            recurringPaymentId: this.recurringPaymentId,
            occurrenceDate: this.occurrenceDate,
            billedAtCutOff: false,
        });
    }

    // Conserva identidad, fecha, número y la marca de corte: cambia lo que se capturó, no cuándo se cargó.
    revised(change: { amount?: Money; description?: string; category?: string | null }): Movement {
        const amount = change.amount ?? this.amount;
        if (amount.amountInCents <= 0) {
            throw new InvalidMovementAmountError("movement amount must be greater than zero");
        }
        const category = change.category === undefined ? this.category : change.category;
        if (category !== null && !isPersonalCategoryKey(category)) {
            throw new DomainValidationError(`invalid movement category ${category}`);
        }
        return new Movement({
            id: this.id,
            accountId: this.accountId,
            destinationAccountId: this.destinationAccountId,
            type: this.type,
            amount,
            category,
            description: change.description ?? this.description,
            date: this.date,
            createdAt: this.createdAt,
            installmentPurchaseId: this.installmentPurchaseId,
            installmentNumber: this.installmentNumber,
            isCashLoan: this.isCashLoan,
            debtCollectionId: this.debtCollectionId,
            postedDate: this.postedDate,
            recurringPaymentId: this.recurringPaymentId,
            occurrenceDate: this.occurrenceDate,
            billedAtCutOff: this.billedAtCutOff,
        });
    }

    static oppositeType(type: MovementType): MovementType {
        return type === MovementType.EXPENSE ? MovementType.INCOME : MovementType.EXPENSE;
    }
}
