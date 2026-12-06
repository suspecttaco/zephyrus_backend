import { Money } from "../value-objects/money.js";
import { InvestmentStatus } from "../enums.js";
import { DomainValidationError, InvestmentNotActiveError } from "../errors.js";

export const INVESTMENT_NAME_MAX_LENGTH = 120;
export const EXPECTED_RETURN_MAX = 1000;

export interface InvestmentProps {
    id: string;
    groupId: string;
    name: string;
    investedInCents: number;
    totalReturnInCents: number;
    expectedReturn: number | null;
    status: InvestmentStatus;
    date: Date;
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
}

function validName(name: string): string {
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > INVESTMENT_NAME_MAX_LENGTH) {
        throw new DomainValidationError(`investment name must have between 1 and 120 characters`);
    }
    return trimmed;
}

function validExpectedReturn(value: number | null): number | null {
    if (value === null) return null;
    // Math.round evita falsos negativos de coma flotante (p. ej. 1.1 * 100 = 110.00000000000001).
    if (
        !Number.isFinite(value) ||
        value < 0 ||
        value > EXPECTED_RETURN_MAX ||
        Math.round(value * 100) / 100 !== value
    ) {
        throw new DomainValidationError(
            `expectedReturn must be between 0 and ${String(EXPECTED_RETURN_MAX)} with at most 2 decimals`,
        );
    }
    return value;
}

export class Investment {
    readonly id: string;
    readonly groupId: string;
    readonly name: string;
    readonly expectedReturn: number | null;
    readonly date: Date;
    readonly createdBy: string;
    readonly createdAt: Date;
    private invested: Money;
    private totalReturnValue: number;
    private status: InvestmentStatus;
    private updatedAtValue: Date;

    private constructor(props: InvestmentProps) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.name = props.name;
        this.invested = Money.fromCents(props.investedInCents);
        this.totalReturnValue = props.totalReturnInCents;
        this.expectedReturn = props.expectedReturn;
        this.status = props.status;
        this.date = props.date;
        this.createdBy = props.createdBy;
        this.createdAt = props.createdAt;
        this.updatedAtValue = props.updatedAt;
    }

    static create(props: {
        id: string;
        groupId: string;
        name: string;
        expectedReturn?: number | null;
        createdBy: string;
        now?: Date;
    }): Investment {
        const now = props.now ?? new Date();
        return new Investment({
            id: props.id,
            groupId: props.groupId.toLowerCase(),
            name: validName(props.name),
            investedInCents: 0,
            totalReturnInCents: 0,
            expectedReturn: validExpectedReturn(props.expectedReturn ?? null),
            status: InvestmentStatus.ACTIVE,
            date: now,
            createdBy: props.createdBy.toLowerCase(),
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: InvestmentProps): Investment {
        validName(props.name);
        validExpectedReturn(props.expectedReturn);
        if (!Number.isSafeInteger(props.investedInCents) || props.investedInCents < 0) {
            throw new DomainValidationError("invested amount must be a non-negative integer");
        }
        if (!Number.isSafeInteger(props.totalReturnInCents)) {
            throw new DomainValidationError("total return must be an integer");
        }
        if (!Object.values(InvestmentStatus).includes(props.status)) {
            throw new DomainValidationError("investment status is not valid");
        }
        return new Investment(props);
    }

    toProps(): InvestmentProps {
        return {
            id: this.id,
            groupId: this.groupId,
            name: this.name,
            investedInCents: this.invested.amountInCents,
            totalReturnInCents: this.totalReturnValue,
            expectedReturn: this.expectedReturn,
            status: this.status,
            date: this.date,
            createdBy: this.createdBy,
            createdAt: this.createdAt,
            updatedAt: this.updatedAtValue,
        };
    }

    get investedAmount(): Money {
        return this.invested;
    }

    get totalReturn(): number {
        return this.totalReturnValue;
    }

    get currentStatus(): InvestmentStatus {
        return this.status;
    }

    get updatedAt(): Date {
        return this.updatedAtValue;
    }

    registerContribution(_userId: string, amountInCents: number, at: Date = new Date()): void {
        if (!Number.isSafeInteger(amountInCents) || amountInCents <= 0) {
            throw new DomainValidationError("contribution amount must be greater than zero");
        }
        this.requireActive();
        const total = this.invested.amountInCents + amountInCents;
        if (!Number.isSafeInteger(total)) throw new DomainValidationError("invested amount is out of range");
        this.invested = Money.fromCents(total);
        this.updatedAtValue = at;
    }

    registerReturn(amountInCents: number, at: Date = new Date()): void {
        if (!Number.isSafeInteger(amountInCents) || amountInCents === 0) {
            throw new DomainValidationError("return amount must be a non-zero integer");
        }
        this.requireActive();
        const total = this.totalReturnValue + amountInCents;
        if (!Number.isSafeInteger(total)) throw new DomainValidationError("total return is out of range");
        this.totalReturnValue = total;
        this.updatedAtValue = at;
    }

    liquidate(): void {
        this.status = InvestmentStatus.LIQUIDATED;
    }

    private requireActive(): void {
        if (this.status !== InvestmentStatus.ACTIVE) throw new InvestmentNotActiveError("investment is not active");
    }
}
