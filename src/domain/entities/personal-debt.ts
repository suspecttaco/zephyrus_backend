import type { CivilDate } from "../civil-date.js";
import { PersonalDebtCancelReason, PersonalDebtOrigin, PersonalDebtStatus } from "../enums.js";
import { BusinessConflictError, DomainValidationError, PersonalDebtPaymentExceedsBalanceError } from "../errors.js";
import { assertTransition } from "../personal-debt-state-machine.js";

export const DEBT_CONCEPT_MAX_LENGTH = 200;
export const MAX_INSTALLMENTS = 120;

export interface DebtInstallment {
    number: number;
    amountInCents: number;
    collectedInCents: number;
    due: boolean;
}

export interface PersonalDebtProps {
    id: string;
    creditorUserId: string;
    contactId: string;
    concept: string;
    amountInCents: number;
    collectedInCents: number;
    status: PersonalDebtStatus;
    origin: PersonalDebtOrigin;
    movementId: string | null;
    purchaseId: string | null;
    creditorAccountId: string;
    date: Date;
    dueDate: CivilDate | null;
    installmentCount: number | null;
    chargedInstallments: number | null;
    advancedInstallments: number | null;
    cancelReason: PersonalDebtCancelReason | null;
    collectedBeforeCancelInCents: number | null;
    idempotencyKey: string | null;
    fingerprint: string | null;
    settledAt: Date | null;
    cancelledAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

export function validConcept(raw: string): string {
    const concept = raw.trim();
    if (concept.length < 1 || concept.length > DEBT_CONCEPT_MAX_LENGTH) {
        throw new DomainValidationError("debt concept must have between 1 and 200 characters");
    }
    return concept;
}

function validAmount(amount: number): number {
    if (!Number.isSafeInteger(amount) || amount < 1) {
        throw new DomainValidationError("debt amount must be a positive integer number of cents");
    }
    return amount;
}

// Cuota k de n: floor(s/n) y un centavo más para las primeras s mod n, así la suma es exacta.
export function splitInstallments(totalInCents: number, count: number): number[] {
    const base = Math.floor(totalInCents / count);
    const extra = totalInCents % count;
    return Array.from({ length: count }, (_, index) => base + (index < extra ? 1 : 0));
}

export class PersonalDebt {
    private constructor(private readonly props: PersonalDebtProps) {}

    static create(input: {
        id: string;
        creditorUserId: string;
        contactId: string;
        concept: string;
        amountInCents: number;
        origin: PersonalDebtOrigin;
        movementId?: string | null;
        purchaseId?: string | null;
        creditorAccountId: string;
        date: Date;
        dueDate?: CivilDate | null;
        installmentCount?: number | null;
        chargedInstallments?: number | null;
        advancedInstallments?: number | null;
        idempotencyKey?: string | null;
        fingerprint?: string | null;
        now?: Date;
    }): PersonalDebt {
        const now = input.now ?? new Date();
        const isPurchase = input.origin === PersonalDebtOrigin.INSTALLMENT_PURCHASE;
        const movementId = input.movementId ?? null;
        const purchaseId = input.purchaseId ?? null;
        if (isPurchase ? purchaseId === null || movementId !== null : movementId === null || purchaseId !== null) {
            throw new DomainValidationError("debt origin and linked records do not match");
        }
        const amountInCents = validAmount(input.amountInCents);
        let installmentCount: number | null = null;
        let chargedInstallments: number | null = null;
        let advancedInstallments: number | null = null;
        if (isPurchase) {
            installmentCount = input.installmentCount ?? null;
            chargedInstallments = input.chargedInstallments ?? 0;
            advancedInstallments = input.advancedInstallments ?? 0;
            if (installmentCount === null || !Number.isInteger(installmentCount)) {
                throw new DomainValidationError("an installment debt requires an installment count");
            }
            PersonalDebt.assertInstallmentState(installmentCount, chargedInstallments, advancedInstallments);
        }
        return new PersonalDebt({
            id: input.id,
            creditorUserId: input.creditorUserId.toLowerCase(),
            contactId: input.contactId,
            concept: validConcept(input.concept),
            amountInCents,
            collectedInCents: 0,
            status: PersonalDebtStatus.ACTIVE,
            origin: input.origin,
            movementId,
            purchaseId,
            creditorAccountId: input.creditorAccountId,
            date: input.date,
            dueDate: input.dueDate ?? null,
            installmentCount,
            chargedInstallments,
            advancedInstallments,
            cancelReason: null,
            collectedBeforeCancelInCents: null,
            idempotencyKey: input.idempotencyKey ?? null,
            fingerprint: input.fingerprint ?? null,
            settledAt: null,
            cancelledAt: null,
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: PersonalDebtProps): PersonalDebt {
        validAmount(props.amountInCents);
        if (props.collectedInCents < 0 || props.collectedInCents > props.amountInCents) {
            throw new DomainValidationError("collected amount must be between zero and the debt amount");
        }
        const full = props.collectedInCents === props.amountInCents;
        if (
            (props.status === PersonalDebtStatus.SETTLED && !full) ||
            (props.status === PersonalDebtStatus.ACTIVE && full)
        ) {
            throw new DomainValidationError("debt status does not match its collected amount");
        }
        return new PersonalDebt(props);
    }

    private static assertInstallmentState(count: number, charged: number, advanced: number): void {
        if (count < 1 || count > MAX_INSTALLMENTS || charged < 0 || advanced < 0 || charged + advanced > count) {
            throw new DomainValidationError("installment counters are out of range");
        }
    }

    get id(): string {
        return this.props.id;
    }
    get creditorUserId(): string {
        return this.props.creditorUserId;
    }
    get contactId(): string {
        return this.props.contactId;
    }
    get concept(): string {
        return this.props.concept;
    }
    get amountInCents(): number {
        return this.props.amountInCents;
    }
    get collectedInCents(): number {
        return this.props.collectedInCents;
    }
    get remainingInCents(): number {
        return this.props.amountInCents - this.props.collectedInCents;
    }
    get status(): PersonalDebtStatus {
        return this.props.status;
    }
    get origin(): PersonalDebtOrigin {
        return this.props.origin;
    }
    get movementId(): string | null {
        return this.props.movementId;
    }
    get purchaseId(): string | null {
        return this.props.purchaseId;
    }
    get creditorAccountId(): string {
        return this.props.creditorAccountId;
    }
    get date(): Date {
        return this.props.date;
    }
    get dueDate(): CivilDate | null {
        return this.props.dueDate;
    }
    get installmentCount(): number | null {
        return this.props.installmentCount;
    }
    get chargedInstallments(): number | null {
        return this.props.chargedInstallments;
    }
    get advancedInstallments(): number | null {
        return this.props.advancedInstallments;
    }
    get cancelReason(): PersonalDebtCancelReason | null {
        return this.props.cancelReason;
    }
    get collectedBeforeCancelInCents(): number | null {
        return this.props.collectedBeforeCancelInCents;
    }
    get idempotencyKey(): string | null {
        return this.props.idempotencyKey;
    }
    get fingerprint(): string | null {
        return this.props.fingerprint;
    }
    get settledAt(): Date | null {
        return this.props.settledAt;
    }
    get cancelledAt(): Date | null {
        return this.props.cancelledAt;
    }
    get createdAt(): Date {
        return this.props.createdAt;
    }
    get updatedAt(): Date {
        return this.props.updatedAt;
    }
    get isActive(): boolean {
        return this.props.status === PersonalDebtStatus.ACTIVE;
    }
    get isCashLoan(): boolean {
        return this.props.origin === PersonalDebtOrigin.CASH_LOAN;
    }
    get isInstallment(): boolean {
        return this.props.origin === PersonalDebtOrigin.INSTALLMENT_PURCHASE;
    }

    // Cuotas del contacto en orden FIFO: lo cobrado cubre primero las más antiguas; son exigibles las ya cargadas por
    // la tarjeta y las adelantadas, que ocupan el final del calendario.
    installmentPlan(): DebtInstallment[] {
        const { installmentCount, chargedInstallments, advancedInstallments } = this.props;
        if (installmentCount === null || chargedInstallments === null || advancedInstallments === null) return [];
        let pool = this.props.collectedInCents;
        return splitInstallments(this.props.amountInCents, installmentCount).map((amountInCents, index) => {
            const number = index + 1;
            const collectedInCents = Math.min(pool, amountInCents);
            pool -= collectedInCents;
            return {
                number,
                amountInCents,
                collectedInCents,
                due: number <= chargedInstallments || number > installmentCount - advancedInstallments,
            };
        });
    }

    pendingOfInstallment(number: number): number {
        const installment = this.installmentPlan().find((entry) => entry.number === number);
        return installment === undefined ? 0 : installment.amountInCents - installment.collectedInCents;
    }

    get dueNowInCents(): number {
        if (!this.isActive) return 0;
        if (!this.isInstallment) return this.remainingInCents;
        const exigible = this.installmentPlan()
            .filter((installment) => installment.due)
            .reduce((sum, installment) => sum + installment.amountInCents, 0);
        return Math.max(0, exigible - this.props.collectedInCents);
    }

    applyCollection(amountInCents: number, at: Date): PersonalDebt {
        if (!this.isActive) throw new BusinessConflictError("the debt does not accept collections");
        validAmount(amountInCents);
        if (amountInCents > this.remainingInCents) {
            throw new PersonalDebtPaymentExceedsBalanceError("the collection exceeds the remaining balance");
        }
        const collectedInCents = this.props.collectedInCents + amountInCents;
        if (!Number.isSafeInteger(collectedInCents)) throw new DomainValidationError("collected amount is too large");
        if (collectedInCents < this.props.amountInCents) {
            return new PersonalDebt({ ...this.props, collectedInCents, updatedAt: at });
        }
        assertTransition(this.props.status, PersonalDebtStatus.SETTLED);
        return new PersonalDebt({
            ...this.props,
            collectedInCents,
            status: PersonalDebtStatus.SETTLED,
            settledAt: at,
            updatedAt: at,
        });
    }

    withDueDate(dueDate: CivilDate | null, at: Date): PersonalDebt {
        if (!this.isActive) throw new BusinessConflictError("the debt no longer has a due date to change");
        return new PersonalDebt({ ...this.props, dueDate, updatedAt: at });
    }

    cancel(reason: PersonalDebtCancelReason, at: Date): PersonalDebt {
        assertTransition(this.props.status, PersonalDebtStatus.CANCELLED);
        return new PersonalDebt({
            ...this.props,
            status: PersonalDebtStatus.CANCELLED,
            cancelReason: reason,
            cancelledAt: at,
            collectedBeforeCancelInCents:
                reason === PersonalDebtCancelReason.PURCHASE_CANCELLED ? this.props.collectedInCents : null,
            updatedAt: at,
        });
    }

    // Asigna el estado de la compra (no suma): reintentar el cargo no duplica efectos.
    syncInstallments(charged: number, advanced: number, at: Date): PersonalDebt {
        const { installmentCount } = this.props;
        if (!this.isInstallment || installmentCount === null) return this;
        if (charged === this.props.chargedInstallments && advanced === this.props.advancedInstallments) return this;
        PersonalDebt.assertInstallmentState(installmentCount, charged, advanced);
        return new PersonalDebt({
            ...this.props,
            chargedInstallments: charged,
            advancedInstallments: advanced,
            updatedAt: at,
        });
    }

    // La compra cambió de calendario o el acreedor corrigió la parte del contacto; lo cobrado no se toca.
    restatePurchase(
        change: { installmentCount: number; charged: number; advanced: number; amountInCents?: number },
        at: Date,
    ): PersonalDebt {
        if (!this.isInstallment || this.props.status === PersonalDebtStatus.CANCELLED) {
            throw new BusinessConflictError("the debt does not belong to the purchase");
        }
        const amountInCents = validAmount(change.amountInCents ?? this.props.amountInCents);
        const resized = amountInCents !== this.props.amountInCents;
        if (resized && !this.isActive) throw new BusinessConflictError("only an active debt can change its amount");
        if (amountInCents < this.props.collectedInCents) {
            throw new BusinessConflictError("the debt amount is below what was already collected");
        }
        const { installmentCount, charged, advanced } = change;
        if (
            !resized &&
            installmentCount === this.props.installmentCount &&
            charged === this.props.chargedInstallments &&
            advanced === this.props.advancedInstallments
        ) {
            return this;
        }
        PersonalDebt.assertInstallmentState(installmentCount, charged, advanced);
        const next = {
            ...this.props,
            amountInCents,
            installmentCount,
            chargedInstallments: charged,
            advancedInstallments: advanced,
            updatedAt: at,
        };
        if (!this.isActive || amountInCents > this.props.collectedInCents) return new PersonalDebt(next);
        assertTransition(this.props.status, PersonalDebtStatus.SETTLED);
        return new PersonalDebt({ ...next, status: PersonalDebtStatus.SETTLED, settledAt: at });
    }

    toProps(): PersonalDebtProps {
        return { ...this.props };
    }
}
