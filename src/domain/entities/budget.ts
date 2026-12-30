import { Money } from "../value-objects/money.js";
import { InvalidBudgetPeriodError } from "../errors.js";

export interface BudgetProps {
    id: string;
    groupId: string;
    categoryId: string;
    customCategory?: boolean;
    limitAmountInCents: number;
    periodStart: Date;
    periodEnd: Date;
    createdBy: string;
}

export class Budget {
    readonly id: string;
    readonly groupId: string;
    readonly categoryId: string;
    readonly customCategory: boolean;
    readonly limitAmount: Money;
    readonly periodStart: Date;
    readonly periodEnd: Date;
    readonly createdBy: string;
    readonly createdAt: Date;

    private constructor(props: Omit<BudgetProps, "limitAmountInCents"> & { limitAmount: Money; createdAt: Date }) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.categoryId = props.categoryId;
        this.customCategory = props.customCategory ?? false;
        this.limitAmount = props.limitAmount;
        this.periodStart = props.periodStart;
        this.periodEnd = props.periodEnd;
        this.createdBy = props.createdBy;
        this.createdAt = props.createdAt;
    }

    static create(props: BudgetProps): Budget {
        return Budget.restore({ ...props, createdAt: new Date() });
    }

    static restore(props: BudgetProps & { createdAt: Date }): Budget {
        if (props.periodEnd <= props.periodStart) {
            throw new InvalidBudgetPeriodError("periodEnd must be after periodStart");
        }
        if (props.limitAmountInCents <= 0) {
            throw new InvalidBudgetPeriodError("limitAmount must be greater than zero");
        }
        return new Budget({
            id: props.id,
            groupId: props.groupId,
            categoryId: props.categoryId,
            customCategory: props.customCategory,
            limitAmount: Money.fromCents(props.limitAmountInCents),
            periodStart: props.periodStart,
            periodEnd: props.periodEnd,
            createdBy: props.createdBy,
            createdAt: props.createdAt,
        });
    }
}
