import { InvalidExpenseError } from "../errors.js";
import { validDeletionTime } from "../text.js";
import { Money } from "../value-objects/money.js";

export interface ExpenseParticipationProps {
    id: string;
    expenseId: string;
    userId: string;
    amount: Money;
    createdAt: Date;
    deletedAt: Date | null;
}

export class ExpenseParticipation {
    readonly id: string;
    readonly expenseId: string;
    readonly userId: string;
    readonly amount: Money;
    readonly createdAt: Date;
    readonly deletedAt: Date | null;

    private constructor(props: ExpenseParticipationProps) {
        this.id = props.id;
        this.expenseId = props.expenseId;
        this.userId = props.userId;
        this.amount = props.amount;
        this.createdAt = props.createdAt;
        this.deletedAt = props.deletedAt;
    }

    isDeleted(): boolean {
        return this.deletedAt !== null;
    }

    toProps(): ExpenseParticipationProps {
        return {
            id: this.id,
            expenseId: this.expenseId,
            userId: this.userId,
            amount: this.amount,
            createdAt: this.createdAt,
            deletedAt: this.deletedAt,
        };
    }

    softDeleted(at: Date): ExpenseParticipation {
        const deletedAt = validDeletionTime(at, this.createdAt, this.deletedAt);
        return new ExpenseParticipation({ ...this.toProps(), deletedAt });
    }

    static create(props: {
        id: string;
        expenseId: string;
        userId: string;
        amountInCents: number;
    }): ExpenseParticipation {
        if (!Number.isInteger(props.amountInCents) || props.amountInCents < 0) {
            throw new InvalidExpenseError("participation amount must be a non-negative integer number of cents");
        }
        return new ExpenseParticipation({
            id: props.id,
            expenseId: props.expenseId,
            userId: props.userId,
            amount: Money.fromCents(props.amountInCents),
            createdAt: new Date(),
            deletedAt: null,
        });
    }

    static restore(props: ExpenseParticipationProps): ExpenseParticipation {
        return new ExpenseParticipation(props);
    }
}
