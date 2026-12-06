import { DomainValidationError } from "../errors.js";
import { Money } from "../value-objects/money.js";

export interface InvestmentContributionRecordProps {
    id: string;
    investmentId: string;
    groupId: string;
    userId: string;
    amountInCents: number;
    createdAt: Date;
}

export class InvestmentContributionRecord {
    readonly id: string;
    readonly investmentId: string;
    readonly groupId: string;
    readonly userId: string;
    readonly amount: Money;
    readonly createdAt: Date;

    private constructor(props: InvestmentContributionRecordProps) {
        this.id = props.id;
        this.investmentId = props.investmentId;
        this.groupId = props.groupId;
        this.userId = props.userId;
        this.amount = Money.fromCents(props.amountInCents);
        this.createdAt = props.createdAt;
    }

    static create(
        props: Omit<InvestmentContributionRecordProps, "createdAt"> & { now?: Date },
    ): InvestmentContributionRecord {
        return InvestmentContributionRecord.restore({ ...props, createdAt: props.now ?? new Date() });
    }

    static restore(props: InvestmentContributionRecordProps): InvestmentContributionRecord {
        if (!Number.isSafeInteger(props.amountInCents) || props.amountInCents <= 0) {
            throw new DomainValidationError("contribution amount must be greater than zero");
        }
        return new InvestmentContributionRecord(props);
    }
}
