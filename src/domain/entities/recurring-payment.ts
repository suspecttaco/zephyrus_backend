import { daysInMonth, type CivilDate } from "../civil-date.js";
import { MovementCategory, RecurringFrequency } from "../enums.js";
import { DomainValidationError } from "../errors.js";
import type { RecurringSchedule } from "../recurring-schedule.js";
import { Money } from "../value-objects/money.js";

export const RECURRING_NAME_MAX_LENGTH = 200;
export const RECURRING_MAX_PROCESSING_DAYS = 10;

export interface RecurringPaymentFields {
    name: string;
    amountInCents: number;
    frequency: RecurringFrequency;
    payDay: number;
    payMonth: number | null;
    startDate: CivilDate;
    accountId: string;
    category: MovementCategory | null;
    processingDays: number;
}

interface RecurringPaymentProps {
    id: string;
    userId: string;
    name: string;
    amount: Money;
    frequency: RecurringFrequency;
    payDay: number;
    payMonth: number | null;
    startDate: CivilDate;
    accountId: string;
    category: MovementCategory | null;
    processingDays: number;
    createdAt: Date;
    updatedAt: Date;
}

function validate(fields: RecurringPaymentFields): RecurringPaymentFields {
    const name = fields.name.trim();
    if (name.length < 1 || name.length > RECURRING_NAME_MAX_LENGTH) {
        throw new DomainValidationError("recurring payment name must have between 1 and 200 characters");
    }
    if (!Number.isSafeInteger(fields.amountInCents) || fields.amountInCents < 1) {
        throw new DomainValidationError("recurring payment amount must be a positive integer number of cents");
    }
    if (!Object.values(RecurringFrequency).includes(fields.frequency)) {
        throw new DomainValidationError("invalid recurring payment frequency");
    }
    if (fields.category !== null && !Object.values(MovementCategory).includes(fields.category)) {
        throw new DomainValidationError(`invalid movement category ${fields.category}`);
    }
    if (
        !Number.isInteger(fields.processingDays) ||
        fields.processingDays < 0 ||
        fields.processingDays > RECURRING_MAX_PROCESSING_DAYS
    ) {
        throw new DomainValidationError("processingDays must be an integer between 0 and 10");
    }
    const { startDate } = fields;
    if (
        !Number.isInteger(startDate.year) ||
        !Number.isInteger(startDate.month) ||
        !Number.isInteger(startDate.day) ||
        startDate.year < 1 ||
        startDate.month < 1 ||
        startDate.month > 12 ||
        startDate.day < 1 ||
        startDate.day > daysInMonth(startDate.year, startDate.month)
    ) {
        throw new DomainValidationError("invalid startDate");
    }
    if (!Number.isInteger(fields.payDay)) throw new DomainValidationError("payDay must be an integer");
    if (fields.frequency === RecurringFrequency.WEEKLY) {
        if (fields.payDay < 1 || fields.payDay > 7) {
            throw new DomainValidationError("weekly payDay must be between 1 (Monday) and 7 (Sunday)");
        }
        if (fields.payMonth !== null) throw new DomainValidationError("payMonth only applies to yearly payments");
    } else if (fields.payDay < 1 || fields.payDay > 31) {
        throw new DomainValidationError("payDay must be between 1 and 31");
    }
    if (fields.frequency === RecurringFrequency.MONTHLY && fields.payMonth !== null) {
        throw new DomainValidationError("payMonth only applies to yearly payments");
    }
    if (fields.frequency === RecurringFrequency.YEARLY) {
        if (
            fields.payMonth === null ||
            !Number.isInteger(fields.payMonth) ||
            fields.payMonth < 1 ||
            fields.payMonth > 12
        ) {
            throw new DomainValidationError("yearly payments require payMonth between 1 and 12");
        }
        // Año bisiesto de referencia: el 29 de febrero se admite y cae el 28 en años comunes.
        if (fields.payDay > daysInMonth(2024, fields.payMonth)) {
            throw new DomainValidationError("payDay does not exist in payMonth");
        }
    }
    return { ...fields, name };
}

export class RecurringPayment {
    readonly id: string;
    readonly userId: string;
    readonly name: string;
    readonly amount: Money;
    readonly frequency: RecurringFrequency;
    readonly payDay: number;
    readonly payMonth: number | null;
    readonly startDate: CivilDate;
    readonly accountId: string;
    readonly category: MovementCategory | null;
    readonly processingDays: number;
    readonly createdAt: Date;
    readonly updatedAt: Date;

    private constructor(props: RecurringPaymentProps) {
        this.id = props.id;
        this.userId = props.userId;
        this.name = props.name;
        this.amount = props.amount;
        this.frequency = props.frequency;
        this.payDay = props.payDay;
        this.payMonth = props.payMonth;
        this.startDate = props.startDate;
        this.accountId = props.accountId;
        this.category = props.category;
        this.processingDays = props.processingDays;
        this.createdAt = props.createdAt;
        this.updatedAt = props.updatedAt;
    }

    static create(props: RecurringPaymentFields & { id: string; userId: string; now?: Date }): RecurringPayment {
        const { id, userId, now, ...fields } = props;
        const valid = validate(fields);
        const at = now ?? new Date();
        return new RecurringPayment({
            id,
            userId: userId.toLowerCase(),
            ...valid,
            amount: Money.fromCents(valid.amountInCents),
            createdAt: at,
            updatedAt: at,
        });
    }

    static restore(props: RecurringPaymentProps): RecurringPayment {
        validate({ ...props, amountInCents: props.amount.amountInCents });
        if (props.updatedAt.getTime() < props.createdAt.getTime()) {
            throw new DomainValidationError("recurring payment update time cannot precede creation");
        }
        return new RecurringPayment(props);
    }

    update(fields: RecurringPaymentFields, now: Date = new Date()): RecurringPayment {
        const valid = validate(fields);
        return new RecurringPayment({
            id: this.id,
            userId: this.userId,
            ...valid,
            amount: Money.fromCents(valid.amountInCents),
            createdAt: this.createdAt,
            updatedAt: now,
        });
    }

    toProps(): RecurringPaymentProps {
        return {
            id: this.id,
            userId: this.userId,
            name: this.name,
            amount: this.amount,
            frequency: this.frequency,
            payDay: this.payDay,
            payMonth: this.payMonth,
            startDate: this.startDate,
            accountId: this.accountId,
            category: this.category,
            processingDays: this.processingDays,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
        };
    }

    get schedule(): RecurringSchedule {
        return {
            frequency: this.frequency,
            payDay: this.payDay,
            payMonth: this.payMonth,
            startDate: this.startDate,
        };
    }
}
