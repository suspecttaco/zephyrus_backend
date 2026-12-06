import { DomainValidationError } from "../errors.js";

export interface InvestmentReturnRecordProps {
    id: string;
    investmentId: string;
    groupId: string;
    amountInCents: number;
    description: string | null;
    registeredBy: string;
    createdAt: Date;
}

export class InvestmentReturnRecord {
    readonly id: string;
    readonly investmentId: string;
    readonly groupId: string;
    readonly amountInCents: number;
    readonly description: string | null;
    readonly registeredBy: string;
    readonly createdAt: Date;

    private constructor(props: InvestmentReturnRecordProps) {
        this.id = props.id;
        this.investmentId = props.investmentId;
        this.groupId = props.groupId;
        this.amountInCents = props.amountInCents;
        this.description = props.description;
        this.registeredBy = props.registeredBy;
        this.createdAt = props.createdAt;
    }

    static create(props: Omit<InvestmentReturnRecordProps, "createdAt"> & { now?: Date }): InvestmentReturnRecord {
        return InvestmentReturnRecord.restore({ ...props, createdAt: props.now ?? new Date() });
    }

    static restore(props: InvestmentReturnRecordProps): InvestmentReturnRecord {
        if (!Number.isSafeInteger(props.amountInCents) || props.amountInCents === 0) {
            throw new DomainValidationError("return amount must be a non-zero integer");
        }
        return new InvestmentReturnRecord(props);
    }
}
