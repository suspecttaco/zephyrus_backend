import { Money } from "../value-objects/money.js";
import { daysBetween, type CivilDate } from "../civil-date.js";
import { isPersonalCategoryKey } from "../category-list.js";
import { PurchaseCycle } from "../enums.js";
import { InstallmentRescheduleError, InvalidInstallmentPurchaseError } from "../errors.js";
import { firstChargeDate } from "../installment-schedule.js";

export type InstallmentPurchaseStatus = "ACTIVE" | "SETTLED" | "CANCELLED";

export interface ChargeSchedule {
    chargeDay: number;
    today: CivilDate;
    // null: tarjeta sin día de corte, que no tiene ciclos.
    cycle: PurchaseCycle | null;
    postedDate?: CivilDate | null;
}

// Con ciclos la primera mensualidad vence el mismo día del alta.
function firstScheduledCharge({ chargeDay, today, cycle, postedDate }: ChargeSchedule): CivilDate {
    return cycle === null ? firstChargeDate(chargeDay, today, PurchaseCycle.NEXT) : { ...(postedDate ?? today) };
}

function assertChargeDay(day: number): void {
    if (!Number.isInteger(day) || day < 1 || day > 31) {
        throw new InvalidInstallmentPurchaseError("chargeDay must be an integer between 1 and 31");
    }
}

function assertCategory(category: string | null): void {
    if (category !== null && !isPersonalCategoryKey(category)) {
        throw new InvalidInstallmentPurchaseError(`invalid purchase category ${category}`);
    }
}

export class InstallmentPurchase {
    readonly id: string;
    readonly accountId: string;
    private _description: string;
    private _category: string | null;
    private _totalAmount: Money;
    private _totalInstallments: number;
    private _paidInstallments: number;
    private _advancedInstallments: number;
    private _partialPaidInCents: number;
    private _monthlyPayment: Money;
    private active: boolean;
    readonly chargeDay: number;
    private _nextChargeDate: CivilDate | null;
    readonly startDate: Date;
    readonly createdAt: Date;
    private _postedDate: CivilDate | null;

    private constructor(props: {
        id: string;
        accountId: string;
        description: string;
        category: string | null;
        totalAmount: Money;
        totalInstallments: number;
        paidInstallments: number;
        advancedInstallments: number;
        partialPaidInCents: number;
        monthlyPayment: Money;
        active: boolean;
        chargeDay: number;
        nextChargeDate: CivilDate | null;
        startDate: Date;
        createdAt: Date;
        postedDate: CivilDate | null;
    }) {
        this._postedDate = props.postedDate;
        this.id = props.id;
        this.accountId = props.accountId;
        this._description = props.description;
        assertCategory(props.category);
        this._category = props.category;
        this._totalAmount = props.totalAmount;
        this._totalInstallments = props.totalInstallments;
        this._paidInstallments = props.paidInstallments;
        this._advancedInstallments = props.advancedInstallments;
        if (
            !Number.isSafeInteger(props.partialPaidInCents) ||
            props.partialPaidInCents < 0 ||
            props.partialPaidInCents >= props.monthlyPayment.amountInCents
        ) {
            throw new InvalidInstallmentPurchaseError("partialPaidInCents must be an integer in [0, monthlyPayment)");
        }
        this._partialPaidInCents = props.partialPaidInCents;
        this._monthlyPayment = props.monthlyPayment;
        this.active = props.active;
        this.chargeDay = props.chargeDay;
        this._nextChargeDate = props.nextChargeDate;
        this.startDate = props.startDate;
        this.createdAt = props.createdAt;
    }

    static create(props: {
        id: string;
        accountId: string;
        description: string;
        totalAmountInCents: number;
        totalInstallments: number;
        monthlyPaymentInCents: number;
        category?: string | null;
        schedule?: ChargeSchedule;
        startDate?: Date;
    }): InstallmentPurchase {
        if (props.totalInstallments <= 0) throw new InvalidInstallmentPurchaseError("totalInstallments must be > 0");
        if (props.monthlyPaymentInCents <= 0) throw new InvalidInstallmentPurchaseError("monthlyPayment must be > 0");
        // multiply redondea con flotantes: un producto fuera del rango seguro falsearía la deuda restante.
        const safe = [props.totalAmountInCents, props.totalInstallments, props.monthlyPaymentInCents].every(
            Number.isSafeInteger,
        );
        if (!safe || !Number.isSafeInteger(props.monthlyPaymentInCents * props.totalInstallments)) {
            throw new InvalidInstallmentPurchaseError("amounts and installments must be safe integers");
        }
        const startDate = props.startDate ?? new Date();
        // Sin calendario (alta directa en pruebas o datos previos) la compra queda sin fecha y el barrido la inicializa.
        const { schedule } = props;
        if (schedule) assertChargeDay(schedule.chargeDay);
        return new InstallmentPurchase({
            id: props.id,
            accountId: props.accountId,
            description: props.description,
            category: props.category ?? null,
            totalAmount: Money.fromCents(props.totalAmountInCents),
            totalInstallments: props.totalInstallments,
            paidInstallments: 0,
            advancedInstallments: 0,
            partialPaidInCents: 0,
            monthlyPayment: Money.fromCents(props.monthlyPaymentInCents),
            active: true,
            chargeDay: schedule ? schedule.chargeDay : startDate.getUTCDate(),
            nextChargeDate: schedule ? firstScheduledCharge(schedule) : null,
            startDate,
            createdAt: new Date(),
            postedDate: schedule?.postedDate ?? null,
        });
    }

    static restore(props: {
        id: string;
        accountId: string;
        description: string;
        category?: string | null;
        totalAmount: Money;
        totalInstallments: number;
        paidInstallments: number;
        advancedInstallments: number;
        partialPaidInCents?: number;
        monthlyPayment: Money;
        active: boolean;
        chargeDay?: number;
        nextChargeDate?: CivilDate | null;
        startDate: Date;
        createdAt: Date;
        postedDate?: CivilDate | null;
    }): InstallmentPurchase {
        return new InstallmentPurchase({
            ...props,
            category: props.category ?? null,
            postedDate: props.postedDate ?? null,
            partialPaidInCents: props.partialPaidInCents ?? 0,
            chargeDay: props.chargeDay ?? props.startDate.getUTCDate(),
            nextChargeDate: props.nextChargeDate ?? null,
        });
    }

    get totalAmount(): Money {
        return this._totalAmount;
    }

    get totalInstallments(): number {
        return this._totalInstallments;
    }

    get monthlyPayment(): Money {
        return this._monthlyPayment;
    }

    get description(): string {
        return this._description;
    }

    get category(): string | null {
        return this._category;
    }

    describe(description: string): void {
        this._description = description;
    }

    categorize(category: string | null): void {
        assertCategory(category);
        this._category = category;
    }

    get remainingInstallments(): number {
        return this.totalInstallments - this._paidInstallments - this._advancedInstallments;
    }

    get partialPaidInCents(): number {
        return this._partialPaidInCents;
    }

    get remainingDebt(): Money {
        return this.monthlyPayment
            .multiply(this.remainingInstallments)
            .subtract(Money.fromCents(this._partialPaidInCents));
    }

    // El abono parcial vive en la ultima mensualidad: solo es la vigente cuando ya no queda otra.
    get nextChargeAmount(): Money {
        if (this.remainingInstallments === 1 && this._partialPaidInCents > 0) {
            return this.monthlyPayment.subtract(Money.fromCents(this._partialPaidInCents));
        }
        return this.monthlyPayment;
    }

    // Todo menos la mensualidad vigente: un adelanto por monto nunca la baja.
    get maxPrepayable(): Money {
        if (!this.active) return Money.zero();
        const room = this.monthlyPayment
            .multiply(this.remainingInstallments - 1)
            .subtract(Money.fromCents(this._partialPaidInCents));
        return room.isNegative() ? Money.zero() : room;
    }

    get isActive(): boolean {
        return this.active;
    }

    get nextChargeDate(): CivilDate | null {
        return this._nextChargeDate === null ? null : { ...this._nextChargeDate };
    }

    get postedDate(): CivilDate | null {
        return this._postedDate === null ? null : { ...this._postedDate };
    }

    get status(): InstallmentPurchaseStatus {
        if (this.active) return "ACTIVE";
        return this.remainingInstallments === 0 ? "SETTLED" : "CANCELLED";
    }

    get prepaidInstallments(): number {
        return this._advancedInstallments;
    }

    get paidInstallments(): number {
        return this._paidInstallments;
    }

    get advancedInstallments(): number {
        return this._advancedInstallments;
    }

    clone(): InstallmentPurchase {
        return new InstallmentPurchase({
            id: this.id,
            accountId: this.accountId,
            description: this._description,
            category: this._category,
            totalAmount: this.totalAmount,
            totalInstallments: this.totalInstallments,
            paidInstallments: this._paidInstallments,
            advancedInstallments: this._advancedInstallments,
            partialPaidInCents: this._partialPaidInCents,
            monthlyPayment: this.monthlyPayment,
            active: this.active,
            chargeDay: this.chargeDay,
            nextChargeDate: this.nextChargeDate,
            startDate: new Date(this.startDate.getTime()),
            createdAt: new Date(this.createdAt.getTime()),
            postedDate: this.postedDate,
        });
    }

    // Una liquidada solo por cargos puede corregirse: sus mensualidades se identifican y vuelven a quedar pendientes.
    assertCanReschedule(): void {
        if (this.status === "CANCELLED") throw new InstallmentRescheduleError("the purchase is cancelled");
        if (this._advancedInstallments > 0 || this._partialPaidInCents > 0) {
            throw new InstallmentRescheduleError("the purchase has advanced installments");
        }
    }

    reschedule(change: {
        postedDate: CivilDate | null;
        paidInstallments: number;
        nextChargeDate: CivilDate | null;
    }): void {
        this.assertCanReschedule();
        const { paidInstallments } = change;
        if (!Number.isInteger(paidInstallments) || paidInstallments < 0 || paidInstallments > this.totalInstallments) {
            throw new InvalidInstallmentPurchaseError("paidInstallments must be between 0 and totalInstallments");
        }
        this._postedDate = change.postedDate;
        this._paidInstallments = paidInstallments;
        this._nextChargeDate = change.nextChargeDate;
        this.active = paidInstallments < this.totalInstallments;
    }

    // Corrección de lo capturado; el estado sale de los contadores nuevos.
    restate(change: {
        totalAmountInCents: number;
        totalInstallments: number;
        monthlyPaymentInCents: number;
        paidInstallments: number;
        advancedInstallments: number;
        partialPaidInCents: number;
        nextChargeDate: CivilDate | null;
    }): void {
        if (this.status === "CANCELLED") throw new InstallmentRescheduleError("the purchase is cancelled");
        const { totalInstallments, monthlyPaymentInCents, paidInstallments, advancedInstallments } = change;
        const remaining = totalInstallments - paidInstallments - advancedInstallments;
        const counters = [totalInstallments, paidInstallments, advancedInstallments, change.partialPaidInCents];
        if (
            !counters.every(Number.isSafeInteger) ||
            totalInstallments < 1 ||
            paidInstallments < 0 ||
            advancedInstallments < 0 ||
            remaining < 0 ||
            monthlyPaymentInCents < 1 ||
            !Number.isSafeInteger(monthlyPaymentInCents * totalInstallments) ||
            change.partialPaidInCents < 0 ||
            change.partialPaidInCents >= monthlyPaymentInCents
        ) {
            throw new InvalidInstallmentPurchaseError("the restated installments are inconsistent");
        }
        this._totalAmount = Money.fromCents(change.totalAmountInCents);
        this._totalInstallments = totalInstallments;
        this._monthlyPayment = Money.fromCents(monthlyPaymentInCents);
        this._paidInstallments = paidInstallments;
        this._advancedInstallments = advancedInstallments;
        this._partialPaidInCents = change.partialPaidInCents;
        this.active = remaining > 0;
        this._nextChargeDate = this.active ? change.nextChargeDate : null;
    }

    cancel(): void {
        if (!this.active) {
            throw new InvalidInstallmentPurchaseError("purchase is already cancelled");
        }
        this.active = false;
        this._nextChargeDate = null;
    }

    assertCanPayInstallment(): void {
        if (!this.active) throw new InvalidInstallmentPurchaseError("purchase is not active");
        if (this.remainingInstallments <= 0) {
            throw new InvalidInstallmentPurchaseError("all installments are already paid");
        }
    }

    // La fecha siguiente sale del cargo previo, no de hoy, para que un cargo atrasado no desplace el calendario.
    chargeNext(next: (previous: CivilDate) => CivilDate): { number: number; chargeDate: CivilDate | null } {
        this.assertCanPayInstallment();
        const chargeDate = this.nextChargeDate;
        this._paidInstallments += 1;
        if (this.remainingInstallments === 0) {
            this.active = false;
            this._nextChargeDate = null;
            this._partialPaidInCents = 0;
        } else if (chargeDate !== null) {
            this._nextChargeDate = next(chargeDate);
        }
        return { number: this._paidInstallments, chargeDate };
    }

    initializeSchedule(nextChargeDate: CivilDate): void {
        if (!this.active) throw new InvalidInstallmentPurchaseError("purchase is not active");
        if (this._nextChargeDate !== null) throw new InvalidInstallmentPurchaseError("schedule is already set");
        this._nextChargeDate = nextChargeDate;
    }

    isChargeDue(today: CivilDate): boolean {
        return this.active && this._nextChargeDate !== null && daysBetween(this._nextChargeDate, today) >= 0;
    }

    assertCanAdvance(count: number): void {
        if (!this.active) throw new InvalidInstallmentPurchaseError("purchase is not active");
        if (!Number.isInteger(count) || count < 1) {
            throw new InvalidInstallmentPurchaseError("installments to advance must be a positive integer");
        }
        if (count > this.remainingInstallments) {
            throw new InvalidInstallmentPurchaseError(
                `cannot advance ${String(count)} installments: only ${String(this.remainingInstallments)} remaining`,
            );
        }
    }

    advanceCost(count: number): Money {
        return this.monthlyPayment.multiply(count).subtract(Money.fromCents(this._partialPaidInCents));
    }

    assertCanPrepayAmount(amount: Money): void {
        if (!this.active) throw new InvalidInstallmentPurchaseError("purchase is not active");
        const cents = amount.amountInCents;
        if (!Number.isSafeInteger(cents) || cents < 1) {
            throw new InvalidInstallmentPurchaseError("amount to prepay must be a positive integer");
        }
        if (cents > this.maxPrepayable.amountInCents) {
            throw new InvalidInstallmentPurchaseError(
                `cannot prepay ${String(cents)} cents: the maximum is ${String(this.maxPrepayable.amountInCents)}`,
            );
        }
    }

    // El monto cubre mensualidades completas desde el final; el sobrante queda como abono a la nueva ultima.
    // El calendario no cambia y, como X <= maxPrepayable, siempre sobrevive la mensualidad vigente.
    prepayAmount(amount: Money): { appliedInstallments: number; partialPaidInCents: number } {
        this.assertCanPrepayAmount(amount);
        const total = amount.amountInCents + this._partialPaidInCents;
        const monthly = this.monthlyPayment.amountInCents;
        const appliedInstallments = Math.floor(total / monthly);
        this._advancedInstallments += appliedInstallments;
        this._partialPaidInCents = total % monthly;
        return { appliedInstallments, partialPaidInCents: this._partialPaidInCents };
    }

    // Adelanta mensualidades: se quitan las ULTIMAS del plan.
    // El pago del mes y el calendario proximo no cambian el plan solo termina antes
    advanceInstallments(count: number): void {
        this.assertCanAdvance(count);
        this._advancedInstallments += count;
        this._partialPaidInCents = 0;
        if (this.remainingInstallments === 0) {
            this.active = false;
            this._nextChargeDate = null;
        }
    }
}
