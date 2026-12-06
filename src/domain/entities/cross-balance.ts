import { DomainValidationError } from "../errors.js";
import { Money } from "../value-objects/money.js";

export interface CrossBalanceProps {
    groupId: string;
    userAId: string;
    userBId: string;
    amount: Money;
    updatedAt: Date;
}

export interface CrossBalanceDebt {
    debtorId: string;
    creditorId: string;
    amount: Money;
}

// Una fila por par no ordenado: userAId < userBId y monto firmado (positivo: A debe a B).
export class CrossBalance {
    readonly groupId: string;
    readonly userAId: string;
    readonly userBId: string;
    readonly amount: Money;
    readonly updatedAt: Date;

    private constructor(props: CrossBalanceProps) {
        this.groupId = props.groupId;
        this.userAId = props.userAId;
        this.userBId = props.userBId;
        this.amount = props.amount;
        this.updatedAt = props.updatedAt;
    }

    isSettled(): boolean {
        return this.amount.isZero();
    }

    debt(): CrossBalanceDebt | null {
        if (this.amount.isZero()) return null;
        if (this.amount.isNegative()) {
            return {
                debtorId: this.userBId,
                creditorId: this.userAId,
                amount: Money.zero().subtract(this.amount),
            };
        }
        return { debtorId: this.userAId, creditorId: this.userBId, amount: this.amount };
    }

    static restore(props: CrossBalanceProps): CrossBalance {
        if (props.userAId === props.userBId) {
            throw new DomainValidationError("a cross balance needs two different users");
        }
        if (props.userAId >= props.userBId) {
            throw new DomainValidationError("userAId must sort before userBId");
        }
        return new CrossBalance(props);
    }

    static create(props: Omit<CrossBalanceProps, "updatedAt">): CrossBalance {
        return CrossBalance.restore({ ...props, updatedAt: new Date() });
    }
}
