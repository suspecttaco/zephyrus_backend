import { InvalidLoanError } from "../errors.js";
import { Money } from "../value-objects/money.js";

export interface LoanPaymentProps {
    id: string;
    loanId: string;
    groupId: string;
    amountInCents: number;
    paidBy: string;
    remainingAfterInCents: number;
    createdAt: Date;
}

export class LoanPayment {
    readonly id: string;
    readonly loanId: string;
    readonly groupId: string;
    readonly amount: Money;
    readonly paidBy: string;
    readonly remainingAfter: Money;
    readonly createdAt: Date;

    private constructor(props: LoanPaymentProps) {
        this.id = props.id;
        this.loanId = props.loanId;
        this.groupId = props.groupId;
        this.amount = Money.fromCents(props.amountInCents);
        this.paidBy = props.paidBy;
        this.remainingAfter = Money.fromCents(props.remainingAfterInCents);
        this.createdAt = props.createdAt;
    }

    static create(props: Omit<LoanPaymentProps, "createdAt"> & { now?: Date }): LoanPayment {
        return LoanPayment.restore({ ...props, createdAt: props.now ?? new Date() });
    }

    static restore(props: LoanPaymentProps): LoanPayment {
        if (props.amountInCents <= 0) throw new InvalidLoanError("payment must be greater than zero");
        if (props.remainingAfterInCents < 0) throw new InvalidLoanError("remaining balance cannot be negative");
        return new LoanPayment(props);
    }
}
