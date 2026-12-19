import { Money } from "../value-objects/money.js";
import { nextCutOffDate } from "../card-cutoff.js";
import { addDays, daysBetween, type CivilDate } from "../civil-date.js";
import type { PurchaseCycle } from "../enums.js";
import { InvalidInstallmentPurchaseError } from "../errors.js";
import { firstChargeDate, nextChargeDateAfter } from "../installment-schedule.js";

export type InstallmentPurchaseStatus = "ACTIVE" | "SETTLED" | "CANCELLED";

export type CycleChargeConflict = "CYCLE_CHARGED" | "CHARGED_FOR_CLOSING_CYCLE";

export interface ChargeSchedule {
    chargeDay: number;
    today: CivilDate;
    cycle: PurchaseCycle;
}

function assertChargeDay(day: number): void {
    if (!Number.isInteger(day) || day < 1 || day > 31) {
        throw new InvalidInstallmentPurchaseError("chargeDay must be an integer between 1 and 31");
    }
}

export class InstallmentPurchase {
    readonly id: string;
    readonly accountId: string;
    readonly description: string;
    readonly totalAmount: Money;
    readonly totalInstallments: number;
    private _paidInstallments: number;
    private _advancedInstallments: number;
    private _partialPaidInCents: number;
    readonly monthlyPayment: Money;
    private active: boolean;
    readonly chargeDay: number;
    private _nextChargeDate: CivilDate | null;
    readonly startDate: Date;
    readonly createdAt: Date;

    private constructor(props: {
        id: string;
        accountId: string;
        description: string;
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
    }) {
        this.id = props.id;
        this.accountId = props.accountId;
        this.description = props.description;
        this.totalAmount = props.totalAmount;
        this.totalInstallments = props.totalInstallments;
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
        this.monthlyPayment = props.monthlyPayment;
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
        schedule?: ChargeSchedule;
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
        const startDate = new Date();
        // Sin calendario (alta directa en pruebas o datos previos) la compra queda sin fecha y el barrido la inicializa.
        const { schedule } = props;
        if (schedule) assertChargeDay(schedule.chargeDay);
        return new InstallmentPurchase({
            id: props.id,
            accountId: props.accountId,
            description: props.description,
            totalAmount: Money.fromCents(props.totalAmountInCents),
            totalInstallments: props.totalInstallments,
            paidInstallments: 0,
            advancedInstallments: 0,
            partialPaidInCents: 0,
            monthlyPayment: Money.fromCents(props.monthlyPaymentInCents),
            active: true,
            chargeDay: schedule ? schedule.chargeDay : startDate.getUTCDate(),
            nextChargeDate: schedule ? firstChargeDate(schedule.chargeDay, schedule.today, schedule.cycle) : null,
            startDate,
            createdAt: new Date(),
        });
    }

    static restore(props: {
        id: string;
        accountId: string;
        description: string;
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
    }): InstallmentPurchase {
        return new InstallmentPurchase({
            ...props,
            partialPaidInCents: props.partialPaidInCents ?? 0,
            chargeDay: props.chargeDay ?? props.startDate.getUTCDate(),
            nextChargeDate: props.nextChargeDate ?? null,
        });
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
            description: this.description,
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
        });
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

    // Carga la siguiente mensualidad (por calendario o por «pagar»): el número sale del contador y la fecha siguiente,
    // del cargo previo, no de hoy, para que pagar por adelantado no desplace el calendario.
    chargeNext(effectiveDay: number = this.chargeDay): { number: number; chargeDate: CivilDate | null } {
        this.assertCanPayInstallment();
        const chargeDate = this.nextChargeDate;
        this._paidInstallments += 1;
        if (this.remainingInstallments === 0) {
            this.active = false;
            this._nextChargeDate = null;
            this._partialPaidInCents = 0;
        } else if (chargeDate !== null) {
            this._nextChargeDate = nextChargeDateAfter(effectiveDay, chargeDate);
        }
        return { number: this._paidInstallments, chargeDate };
    }

    initializeSchedule(nextChargeDate: CivilDate): void {
        if (!this.active) throw new InvalidInstallmentPurchaseError("purchase is not active");
        if (this._nextChargeDate !== null) throw new InvalidInstallmentPurchaseError("schedule is already set");
        this._nextChargeDate = nextChargeDate;
    }

    // El día del corte conviven el ciclo que cierra y el que abre: el que abre no tiene cargo previo solo si
    // no se ha cargado ninguna mensualidad (paidInstallments === 0) y su fecha cae en el corte siguiente.
    cycleChargeConflict(effectiveDay: number, today: CivilDate): CycleChargeConflict | null {
        if (this._nextChargeDate === null) return null;
        const closing = nextCutOffDate(effectiveDay, today);
        if (daysBetween(closing, this._nextChargeDate) <= 0) return null;
        if (daysBetween(today, closing) !== 0) return "CYCLE_CHARGED";
        const opensToday =
            this._paidInstallments === 0 &&
            daysBetween(nextCutOffDate(effectiveDay, addDays(closing, 1)), this._nextChargeDate) <= 0;
        return opensToday ? null : "CHARGED_FOR_CLOSING_CYCLE";
    }

    isCycleCharged(effectiveDay: number, today: CivilDate): boolean {
        return this.cycleChargeConflict(effectiveDay, today) !== null;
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
