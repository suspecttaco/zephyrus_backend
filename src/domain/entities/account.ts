import { Money } from "../value-objects/money.js";
import { AccountType, MovementType, PurchaseCycle } from "../enums.js";
import {
    DomainValidationError,
    CreditLimitExceededError,
    InvalidTransferError,
    NegativeBalanceError,
    BusinessConflictError,
} from "../errors.js";

function assertPaymentDueDays(value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > 28) {
        throw new DomainValidationError("paymentDueDays must be an integer between 1 and 28");
    }
}

function assertPurchaseCycle(value: unknown): asserts value is PurchaseCycle {
    if (!Object.values(PurchaseCycle).includes(value as PurchaseCycle)) {
        throw new DomainValidationError("cutOffDayPurchaseCycle must be NEXT or CLOSING");
    }
}

function assertPositiveAmount(amount: Money): void {
    if (amount.amountInCents <= 0) throw new DomainValidationError("amount must be greater than zero");
}

export class Account {
    readonly id: string;
    readonly userId: string;
    readonly name: string;
    readonly type: AccountType;
    private balance: Money;
    readonly creditLimit: Money | null;
    readonly cutOffDay: number | null;
    readonly paymentDueDays: number | null;
    readonly cutOffDayPurchaseCycle: PurchaseCycle | null;
    private reserved: Money;
    readonly createdAt: Date;

    private constructor(props: {
        id: string;
        userId: string;
        name: string;
        type: AccountType;
        balance: Money;
        creditLimit: Money | null;
        cutOffDay: number | null;
        paymentDueDays: number | null;
        cutOffDayPurchaseCycle: PurchaseCycle | null;
        installmentReserved: Money;
        createdAt: Date;
    }) {
        this.id = props.id;
        this.userId = props.userId;
        this.name = props.name;
        this.type = props.type;
        this.balance = props.balance;
        this.creditLimit = props.creditLimit;
        this.cutOffDay = props.cutOffDay;
        this.paymentDueDays = props.paymentDueDays;
        this.cutOffDayPurchaseCycle = props.cutOffDayPurchaseCycle;
        this.reserved = props.installmentReserved;
        this.createdAt = props.createdAt;
        this.assertValidBalance(props.balance);
    }

    static create(props: {
        id: string;
        userId: string;
        name: string;
        type: AccountType;
        creditLimitInCents?: number | null;
        cutOffDay?: number | null;
        paymentDueDays?: number | null;
        cutOffDayPurchaseCycle?: PurchaseCycle | null;
    }): Account {
        if (props.type === AccountType.CREDIT && (!props.creditLimitInCents || props.creditLimitInCents <= 0)) {
            throw new DomainValidationError("credit accounts require a positive creditLimit");
        }

        if (props.type !== AccountType.CREDIT && props.creditLimitInCents) {
            throw new DomainValidationError("only credit accounts can have a creditLimit");
        }

        if (
            props.cutOffDay != null &&
            (!Number.isInteger(props.cutOffDay) || props.cutOffDay < 1 || props.cutOffDay > 31)
        ) {
            throw new DomainValidationError("cutOffDay must be an integer between 1 and 31");
        }

        const paymentDueDays = props.paymentDueDays ?? null;
        if (paymentDueDays !== null) {
            assertPaymentDueDays(paymentDueDays);
            if (props.type !== AccountType.CREDIT || props.cutOffDay == null) {
                throw new DomainValidationError("paymentDueDays requires a credit account with a cutOffDay");
            }
        }

        let cutOffDayPurchaseCycle: PurchaseCycle | null = null;
        if (props.type === AccountType.CREDIT) {
            cutOffDayPurchaseCycle = props.cutOffDayPurchaseCycle ?? PurchaseCycle.NEXT;
            assertPurchaseCycle(cutOffDayPurchaseCycle);
            if (cutOffDayPurchaseCycle === PurchaseCycle.CLOSING && props.cutOffDay == null) {
                throw new DomainValidationError("cutOffDayPurchaseCycle CLOSING requires a cutOffDay");
            }
        } else if (props.cutOffDayPurchaseCycle != null) {
            throw new DomainValidationError("cutOffDayPurchaseCycle requires a credit account");
        }

        return new Account({
            id: props.id,
            userId: props.userId,
            name: props.name,
            type: props.type,
            balance: Money.zero(),
            creditLimit: props.creditLimitInCents ? Money.fromCents(props.creditLimitInCents) : null,
            cutOffDay: props.cutOffDay ?? null,
            paymentDueDays,
            cutOffDayPurchaseCycle,
            installmentReserved: Money.zero(),
            createdAt: new Date(),
        });
    }

    static restore(props: {
        id: string;
        userId: string;
        name: string;
        type: AccountType;
        balance: Money;
        creditLimit: Money | null;
        cutOffDay: number | null;
        paymentDueDays?: number | null;
        cutOffDayPurchaseCycle?: PurchaseCycle | null;
        installmentReserved?: Money;
        createdAt: Date;
    }): Account {
        const paymentDueDays = props.paymentDueDays ?? null;
        if (paymentDueDays !== null) assertPaymentDueDays(paymentDueDays);
        const defaultCycle = props.type === AccountType.CREDIT ? PurchaseCycle.NEXT : null;
        return new Account({
            ...props,
            paymentDueDays,
            cutOffDayPurchaseCycle: props.cutOffDayPurchaseCycle ?? defaultCycle,
            installmentReserved: props.installmentReserved ?? Money.zero(),
        });
    }

    get currentBalance(): Money {
        return this.balance;
    }

    get installmentReserved(): Money {
        return this.reserved;
    }

    // El saldo a favor no amplía el límite: solo la deuda cargada y lo reservado lo reducen.
    get availableCredit(): Money | null {
        if (this.type !== AccountType.CREDIT || !this.creditLimit) return null;
        return this.creditLimit.subtract(this.usedCredit()).subtract(this.reserved);
    }

    get balanceInFavor(): Money {
        if (this.type !== AccountType.CREDIT || !this.balance.isNegative()) return Money.zero();
        return Money.zero().subtract(this.balance);
    }

    clone(): Account {
        return new Account({
            id: this.id,
            userId: this.userId,
            name: this.name,
            type: this.type,
            balance: this.balance,
            creditLimit: this.creditLimit,
            cutOffDay: this.cutOffDay,
            paymentDueDays: this.paymentDueDays,
            cutOffDayPurchaseCycle: this.cutOffDayPurchaseCycle,
            installmentReserved: this.reserved,
            createdAt: new Date(this.createdAt.getTime()),
        });
    }

    update(changes: {
        name: string;
        creditLimitInCents?: number | null;
        cutOffDay?: number | null;
        paymentDueDays?: number | null;
        cutOffDayPurchaseCycle?: PurchaseCycle;
    }): Account {
        if (typeof changes.name !== "string" || changes.name.trim().length === 0) {
            throw new DomainValidationError("account name must be a non-empty string");
        }

        let creditLimit = this.creditLimit;
        if (changes.creditLimitInCents !== undefined) {
            if (this.type !== AccountType.CREDIT) {
                if (changes.creditLimitInCents !== null) {
                    throw new BusinessConflictError("credit limit only applies to credit accounts");
                }
                creditLimit = null;
            } else {
                const cents = changes.creditLimitInCents;
                if (cents === null) {
                    throw new DomainValidationError("credit accounts require a credit limit");
                }
                if (!Number.isInteger(cents) || cents <= 0) {
                    throw new DomainValidationError("creditLimitInCents must be a positive integer");
                }
                const nextLimit = Money.fromCents(cents);
                if (this.usedCredit().add(this.reserved).isGreaterThan(nextLimit)) {
                    throw new BusinessConflictError(
                        "credit limit cannot be lower than the debt already used plus the reserved installments",
                    );
                }
                creditLimit = nextLimit;
            }
        }

        let cutOffDay = this.cutOffDay;
        if (changes.cutOffDay !== undefined) {
            if (changes.cutOffDay === null) {
                cutOffDay = null;
            } else {
                if (!Number.isInteger(changes.cutOffDay) || changes.cutOffDay < 1 || changes.cutOffDay > 31) {
                    throw new DomainValidationError("cutOffDay must be an integer between 1 and 31");
                }
                cutOffDay = changes.cutOffDay;
            }
        }

        let paymentDueDays = this.paymentDueDays;
        if (changes.paymentDueDays !== undefined) {
            if (changes.paymentDueDays !== null) {
                assertPaymentDueDays(changes.paymentDueDays);
                if (this.type !== AccountType.CREDIT) {
                    throw new BusinessConflictError("paymentDueDays only applies to credit accounts");
                }
            }
            paymentDueDays = changes.paymentDueDays;
        }
        if (paymentDueDays !== null && cutOffDay === null) {
            throw new BusinessConflictError("paymentDueDays requires a cutOffDay");
        }

        let cutOffDayPurchaseCycle = this.cutOffDayPurchaseCycle;
        if (changes.cutOffDayPurchaseCycle !== undefined) {
            assertPurchaseCycle(changes.cutOffDayPurchaseCycle);
            if (this.type !== AccountType.CREDIT) {
                throw new BusinessConflictError("cutOffDayPurchaseCycle only applies to credit accounts");
            }
            cutOffDayPurchaseCycle = changes.cutOffDayPurchaseCycle;
        }
        if (cutOffDayPurchaseCycle === PurchaseCycle.CLOSING && cutOffDay === null) {
            throw new BusinessConflictError("cutOffDayPurchaseCycle CLOSING requires a cutOffDay");
        }

        return new Account({
            id: this.id,
            userId: this.userId,
            name: changes.name,
            type: this.type,
            balance: this.balance,
            creditLimit,
            cutOffDay,
            paymentDueDays,
            cutOffDayPurchaseCycle,
            installmentReserved: this.reserved,
            createdAt: new Date(this.createdAt.getTime()),
        });
    }

    applyMovement(type: MovementType, amount: Money): void {
        switch (type) {
            case MovementType.EXPENSE:
                this.withdraw(amount);
                break;
            case MovementType.INCOME:
                this.deposit(amount);
                break;
            case MovementType.TRANSFER:
                throw new InvalidTransferError("a transfer needs a direction: use transferOut or transferIn");
        }
    }

    transferOut(amount: Money): void {
        this.withdraw(amount);
    }

    transferIn(amount: Money): void {
        this.deposit(amount);
    }

    reserveCredit(amount: Money): void {
        this.assertCreditAccount();
        assertPositiveAmount(amount);
        this.assertFitsLimit(this.usedCredit(), this.reserved.add(amount));
        this.reserved = this.reserved.add(amount);
    }

    releaseReserve(amount: Money): void {
        this.assertCreditAccount();
        assertPositiveAmount(amount);
        this.assertReservedCovers(amount);
        this.reserved = this.reserved.subtract(amount);
    }

    // La mensualidad ya estaba reservada: pasa a saldo sin volver a comprobar el límite, que un cargo vencido no debe fallar.
    chargeReservedInstallment(amount: Money): void {
        this.assertCreditAccount();
        assertPositiveAmount(amount);
        this.assertReservedCovers(amount);
        this.reserved = this.reserved.subtract(amount);
        this.balance = this.balance.add(amount);
    }

    // Deshace un cargo que vuelve a quedar pendiente: no es un reembolso y no exige cupo, ya estaba dentro del límite.
    unchargeInstallment(amount: Money): void {
        this.assertCreditAccount();
        assertPositiveAmount(amount);
        this.balance = this.balance.subtract(amount);
        this.reserved = this.reserved.add(amount);
    }

    // Reexpresa lo comprometido por una compra: saldo y reserva se ajustan juntos y solo un aumento exige cupo.
    restateInstallments(change: { chargedDeltaInCents: number; reservedDeltaInCents: number }): void {
        this.assertCreditAccount();
        const balance = this.balance.add(Money.fromCents(change.chargedDeltaInCents));
        const reserved = this.reserved.add(Money.fromCents(change.reservedDeltaInCents));
        if (reserved.isNegative()) throw new DomainValidationError("amount exceeds the reserved installments");
        if (change.chargedDeltaInCents + change.reservedDeltaInCents > 0) {
            this.assertFitsLimit(balance.isNegative() ? Money.zero() : balance, reserved);
        }
        this.balance = balance;
        this.reserved = reserved;
    }

    refund(amount: Money): void {
        this.assertCreditAccount();
        assertPositiveAmount(amount);
        this.balance = this.balance.subtract(amount);
    }

    // Solo se paga la deuda ya cargada: la reserva MSI se cobra por ciclo y un pago de más no debe dejar saldo a favor.
    payCard(amount: Money): void {
        if (this.type !== AccountType.CREDIT) {
            throw new DomainValidationError("card payments only apply to credit accounts");
        }
        assertPositiveAmount(amount);
        const used = this.usedCredit();
        if (used.amountInCents === 0) throw new BusinessConflictError("card has no debt");
        if (amount.isGreaterThan(used)) {
            throw new BusinessConflictError(
                `payment exceeds the card debt; maximum ${String(used.amountInCents)} cents`,
            );
        }
        this.balance = this.balance.subtract(amount);
    }

    private usedCredit(): Money {
        return this.balance.isNegative() ? Money.zero() : this.balance;
    }

    private assertCreditAccount(): void {
        if (this.type !== AccountType.CREDIT) {
            throw new DomainValidationError("installment reserves only apply to credit accounts");
        }
    }

    private assertReservedCovers(amount: Money): void {
        if (amount.isGreaterThan(this.reserved)) {
            throw new DomainValidationError("amount exceeds the reserved installments");
        }
    }

    // Estado previo al cargo que falla: el cliente ve cuánto puede gastar aún, nunca el límite ni la reserva por separado.
    private freeCreditInCents(): number {
        if (!this.creditLimit) return 0;
        return Math.max(
            0,
            this.creditLimit.amountInCents - this.usedCredit().amountInCents - this.reserved.amountInCents,
        );
    }

    private assertFitsLimit(used: Money, reserved: Money): void {
        if (this.creditLimit && used.add(reserved).isGreaterThan(this.creditLimit)) {
            throw new CreditLimitExceededError(`account ${this.id} exceeds its credit limit`, this.freeCreditInCents());
        }
    }

    private withdraw(amount: Money): void {
        if (this.type !== AccountType.CREDIT) {
            this.setBalance(this.balance.subtract(amount));
            return;
        }
        const next = this.balance.add(amount);
        this.assertFitsLimit(next.isNegative() ? Money.zero() : next, this.reserved);
        this.balance = next;
    }

    private deposit(amount: Money): void {
        this.setBalance(this.type === AccountType.CREDIT ? this.balance.subtract(amount) : this.balance.add(amount));
    }

    private setBalance(next: Money): void {
        this.assertValidBalance(next);
        this.balance = next;
    }

    // Una tarjeta ya sobre el límite (por reserva de compras previas) se rehidrata: solo se frenan los aumentos de uso.
    private assertValidBalance(balance: Money): void {
        if (this.type !== AccountType.CREDIT && balance.isNegative()) {
            throw new NegativeBalanceError(
                `account ${this.id} cannot have a negative balance`,
                Math.max(0, this.balance.amountInCents),
            );
        }
    }
}
