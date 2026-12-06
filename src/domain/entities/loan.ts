import { Money } from "../value-objects/money.js";
import { LoanStatus } from "../enums.js";
import { InvalidLoanError, LoanAlreadySettledError, LoanPaymentExceedsBalanceError } from "../errors.js";

export interface LoanProps {
    id: string;
    groupId: string;
    lenderId: string;
    borrowerId: string;
    loanedAmountInCents: number;
    remainingInCents: number;
    description: string;
    status: LoanStatus;
    date: Date;
    createdBy: string;
    settledAt: Date | null;
    settledBy: string | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface LoanActor {
    userId: string;
    at: Date;
}

export class Loan {
    readonly id: string;
    readonly groupId: string;
    readonly lenderId: string;
    readonly borrowerId: string;
    readonly loanedAmount: Money;
    readonly description: string;
    readonly date: Date;
    readonly createdBy: string;
    readonly createdAt: Date;
    private remaining: Money;
    private status: LoanStatus;
    private settledAtValue: Date | null;
    private settledByValue: string | null;
    private updatedAtValue: Date;

    private constructor(props: LoanProps) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.lenderId = props.lenderId;
        this.borrowerId = props.borrowerId;
        this.loanedAmount = Money.fromCents(props.loanedAmountInCents);
        this.remaining = Money.fromCents(props.remainingInCents);
        this.description = props.description;
        this.date = props.date;
        this.status = props.status;
        this.createdBy = props.createdBy;
        this.settledAtValue = props.settledAt;
        this.settledByValue = props.settledBy;
        this.createdAt = props.createdAt;
        this.updatedAtValue = props.updatedAt;
    }

    static create(props: {
        id: string;
        groupId: string;
        lenderId: string;
        borrowerId: string;
        loanedAmountInCents: number;
        description: string;
        createdBy?: string;
        now?: Date;
    }): Loan {
        const lenderId = props.lenderId.toLowerCase();
        const borrowerId = props.borrowerId.toLowerCase();
        if (lenderId === borrowerId) {
            throw new InvalidLoanError("lender and borrower must be different users");
        }

        const amount = Money.fromCents(props.loanedAmountInCents);
        if (amount.isNegative() || amount.isZero()) {
            throw new InvalidLoanError("loanedAmount must be greater than zero");
        }
        const now = props.now ?? new Date();
        return new Loan({
            id: props.id,
            groupId: props.groupId.toLowerCase(),
            lenderId,
            borrowerId,
            loanedAmountInCents: amount.amountInCents,
            remainingInCents: amount.amountInCents,
            description: props.description,
            status: LoanStatus.ACTIVE,
            date: now,
            createdBy: (props.createdBy ?? lenderId).toLowerCase(),
            settledAt: null,
            settledBy: null,
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: LoanProps): Loan {
        if (props.lenderId === props.borrowerId) {
            throw new InvalidLoanError("lender and borrower must be different users");
        }
        if (props.loanedAmountInCents <= 0) throw new InvalidLoanError("loanedAmount must be greater than zero");
        if (props.remainingInCents < 0 || props.remainingInCents > props.loanedAmountInCents) {
            throw new InvalidLoanError("remaining balance is out of range");
        }
        const settled = props.status === LoanStatus.PAID;
        if (settled !== (props.remainingInCents === 0)) {
            throw new InvalidLoanError("status does not match the remaining balance");
        }
        if (settled !== (props.settledAt !== null) || settled !== (props.settledBy !== null)) {
            throw new InvalidLoanError("settlement data does not match the status");
        }
        return new Loan(props);
    }

    toProps(): LoanProps {
        return {
            id: this.id,
            groupId: this.groupId,
            lenderId: this.lenderId,
            borrowerId: this.borrowerId,
            loanedAmountInCents: this.loanedAmount.amountInCents,
            remainingInCents: this.remaining.amountInCents,
            description: this.description,
            status: this.status,
            date: this.date,
            createdBy: this.createdBy,
            settledAt: this.settledAtValue,
            settledBy: this.settledByValue,
            createdAt: this.createdAt,
            updatedAt: this.updatedAtValue,
        };
    }

    get remainingBalance(): Money {
        return this.remaining;
    }

    get currentStatus(): LoanStatus {
        return this.status;
    }

    get settledAt(): Date | null {
        return this.settledAtValue;
    }

    get settledBy(): string | null {
        return this.settledByValue;
    }

    get updatedAt(): Date {
        return this.updatedAtValue;
    }

    applyPayment(amount: Money, by: LoanActor): void {
        if (this.status === LoanStatus.PAID) throw new LoanAlreadySettledError("loan is already settled");
        if (amount.isNegative() || amount.isZero()) {
            throw new InvalidLoanError("payment must be greater than zero");
        }
        if (amount.isGreaterThan(this.remaining)) {
            throw new LoanPaymentExceedsBalanceError("the payment exceeds the remaining balance");
        }
        this.remaining = this.remaining.subtract(amount);
        this.updatedAtValue = by.at;
        if (this.remaining.isZero()) {
            this.status = LoanStatus.PAID;
            this.settledAtValue = by.at;
            this.settledByValue = by.userId.toLowerCase();
        }
    }

    // Sin actor es la vía heredada: no conoce al usuario y atribuye la liquidación al prestamista.
    settle(by?: LoanActor): void {
        if (this.status === LoanStatus.PAID) throw new LoanAlreadySettledError("loan is already settled");
        this.applyPayment(this.remaining, by ?? { userId: this.lenderId, at: new Date() });
    }
}
