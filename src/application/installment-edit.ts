import { civilToIso, type CivilDate } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import type { Movement } from "../domain/entities/movement.js";
import type { PersonalDebt } from "../domain/entities/personal-debt.js";
import { MovementType, PersonalDebtStatus, PurchaseCycle } from "../domain/enums.js";
import { DebtAmountRejectedError, InstallmentEditConflictError, InstallmentRescheduleError } from "../domain/errors.js";
import { firstChargeDate, nextChargeDateAfter } from "../domain/installment-schedule.js";
import { restateInstallments } from "../domain/installment-restatement.js";
import { nextCycleOpening } from "../domain/statement-cycle.js";
import { Money } from "../domain/value-objects/money.js";
import { todayIn } from "./business-date.js";
import { chargeDueInstallments } from "./charge-due-installments.js";
import type { DomainEventDraft } from "./domain-event-recorder.js";
import { effectivePostingDate, numberCharges, type CycleShift } from "./installment-reschedule.js";
import { hasStatementCycle } from "./statement-activity.js";
import { cycleOfMovement } from "./statement-cycle.js";

export interface InstallmentEditChanges {
    adjusted: { installmentNumber: number; date: string; fromInCents: number; toInCents: number }[];
    removed: { installmentNumber: number; amountInCents: number; date: string }[];
    created: { installmentNumber: number; amountInCents: number; date: string }[];
}

export interface DebtRestatement {
    before: PersonalDebt;
    after: PersonalDebt;
}

export interface InstallmentEditRequest {
    description?: string;
    category?: string | null;
    totalAmountInCents?: number;
    totalInstallments?: number;
    debtAmounts?: readonly { debtId: string; amountInCents: number }[];
}

export interface InstallmentEditPlan {
    changed: boolean;
    amountsChanged: boolean;
    purchase: InstallmentPurchase;
    account: Account;
    saved: Movement[];
    removed: Movement[];
    changes: InstallmentEditChanges;
    debts: DebtRestatement[];
    debtExcessInCents: number;
    cardDebtChangeInCents: number;
    shifts: CycleShift[];
    events: DomainEventDraft[];
}

const ADVANCE_DESCRIPTION = /^Adelanto (de |por monto: )/;
const CHARGE_DESCRIPTION = /^Cargo de mensualidad \d+\/\d+: /;
const UNIDENTIFIED = "the charged installments cannot be identified";

// El texto de la compra va tras el primer «: »; el prefijo de cada movimiento nunca lo contiene.
function describedAs(current: string, description: string): string {
    const separator = current.indexOf(": ");
    return separator < 0 ? current : `${current.slice(0, separator + 2)}${description}`;
}

const totalOf = (movements: readonly Movement[]): number =>
    movements.reduce((sum, movement) => sum + movement.amount.amountInCents, 0);

// Sin importes solo cambia el texto y la categoría; los cargos no se interpretan.
function rewriteTexts(plan: InstallmentEditPlan, movements: readonly Movement[], rewrite: Rewrite): void {
    for (const movement of movements) {
        // El reembolso no lleva categoría.
        const charged = movement.type === MovementType.EXPENSE;
        const change = {
            ...(rewrite.description ? { description: describedAs(movement.description, rewrite.description) } : {}),
            ...(rewrite.category !== undefined && charged ? { category: rewrite.category } : {}),
        };
        if (Object.keys(change).length > 0) plan.saved.push(movement.revised(change));
    }
}

interface Rewrite {
    description?: string;
    category?: string | null;
}

// Fecha del siguiente cargo de una compra que vuelve a tener mensualidades sin un calendario vigente.
function resumedChargeDate(
    purchase: InstallmentPurchase,
    account: Account,
    lastCharge: Movement | undefined,
    zone: string,
): CivilDate {
    const cycle = hasStatementCycle(account);
    if (lastCharge) {
        const last = todayIn(lastCharge.date, zone);
        return cycle ? nextCycleOpening(account, last) : nextChargeDateAfter(purchase.chargeDay, last);
    }
    return cycle
        ? effectivePostingDate(purchase, purchase.postedDate, zone)
        : firstChargeDate(purchase.chargeDay, todayIn(purchase.startDate, zone), PurchaseCycle.NEXT);
}

function restateAmounts(
    plan: InstallmentEditPlan,
    movements: readonly Movement[],
    input: { totalInCents: number; installments: number; rewrite: Rewrite; today: CivilDate; zone: string },
): void {
    const { purchase, account } = plan;
    const { today, zone, rewrite } = input;
    if (purchase.status === "CANCELLED") throw new InstallmentRescheduleError("the purchase is cancelled");

    const expenses = movements.filter((movement) => movement.type === MovementType.EXPENSE);
    const advances = expenses.filter(
        (movement) => movement.installmentNumber === null && ADVANCE_DESCRIPTION.test(movement.description),
    );
    const charged = numberCharges(
        expenses.filter((movement) => !advances.includes(movement)),
        purchase.paidInstallments,
    );
    const monthlyBefore = purchase.monthlyPayment.amountInCents;
    const committedBefore = monthlyBefore * purchase.totalInstallments;
    const coveredBefore =
        monthlyBefore * (purchase.paidInstallments + purchase.advancedInstallments) + purchase.partialPaidInCents;
    if (totalOf(expenses) !== coveredBefore) throw new InstallmentRescheduleError(UNIDENTIFIED);

    const outcome = restateInstallments({
        totalInCents: input.totalInCents,
        installments: input.installments,
        charged: purchase.paidInstallments,
        advancedInCents: totalOf(advances),
    });
    if ("minimumTotalInCents" in outcome) {
        throw new InstallmentEditConflictError("advances_exceed_total", outcome);
    }
    const remainingBefore = purchase.remainingDebt.amountInCents;
    if (remainingBefore > account.installmentReserved.amountInCents) {
        throw new Error("the card reserve is lower than the remaining installments");
    }

    const cycle = hasStatementCycle(account);
    const cycleOf = (movement: Movement): CivilDate | null => (cycle ? cycleOfMovement(account, movement, zone) : null);
    let chargedDeltaInCents = 0;
    let lastKept: Movement | undefined;
    for (const [number, movement] of [...charged].sort(([a], [b]) => a - b)) {
        const before = movement.amount.amountInCents;
        const date = civilToIso(todayIn(movement.date, zone));
        const after = outcome.chargeAmounts.at(number - 1);
        if (after === undefined) {
            chargedDeltaInCents -= before;
            plan.removed.push(movement);
            plan.changes.removed.push({ installmentNumber: number, amountInCents: before, date });
            plan.shifts.push({ before: cycleOf(movement), after: null });
            continue;
        }
        chargedDeltaInCents += after - before;
        const revised = movement.revised({
            amount: Money.fromCents(after),
            description: CHARGE_DESCRIPTION.test(movement.description)
                ? `Cargo de mensualidad ${String(number)}/${String(input.installments)}: ${purchase.description}`
                : rewrite.description === undefined
                  ? movement.description
                  : describedAs(movement.description, purchase.description),
            ...(rewrite.category === undefined ? {} : { category: rewrite.category }),
        });
        lastKept = revised;
        if (after !== before) {
            plan.changes.adjusted.push({ installmentNumber: number, date, fromInCents: before, toInCents: after });
            plan.shifts.push({ before: cycleOf(movement), after: cycleOf(revised), amountChanged: true });
        }
        if (
            after !== before ||
            revised.description !== movement.description ||
            revised.category !== movement.category
        ) {
            plan.saved.push(revised);
        }
    }
    rewriteTexts(plan, advances, rewrite);

    const kept = outcome.chargeAmounts.length;
    const remaining = input.installments - kept - outcome.advancedInstallments;
    const current = purchase.isActive ? purchase.nextChargeDate : null;
    plan.cardDebtChangeInCents = outcome.monthlyPaymentInCents * input.installments - committedBefore;
    purchase.restate({
        totalAmountInCents: input.totalInCents,
        totalInstallments: input.installments,
        monthlyPaymentInCents: outcome.monthlyPaymentInCents,
        paidInstallments: kept,
        advancedInstallments: outcome.advancedInstallments,
        partialPaidInCents: outcome.partialPaidInCents,
        nextChargeDate: remaining > 0 ? (current ?? resumedChargeDate(purchase, account, lastKept, zone)) : null,
    });
    account.restateInstallments({
        chargedDeltaInCents,
        reservedDeltaInCents: purchase.remainingDebt.amountInCents - remainingBefore,
    });

    const due = chargeDueInstallments({ purchase, account, today, zone });
    for (const movement of due.movements) {
        plan.saved.push(movement);
        plan.changes.created.push({
            installmentNumber: movement.installmentNumber ?? 0,
            amountInCents: movement.amount.amountInCents,
            date: civilToIso(todayIn(movement.date, zone)),
        });
        plan.shifts.push({ before: null, after: cycleOf(movement) });
    }
    plan.events = due.events;
}

function restateDebts(
    plan: InstallmentEditPlan,
    debts: readonly PersonalDebt[],
    debtAmounts: NonNullable<InstallmentEditRequest["debtAmounts"]>,
    at: Date,
): void {
    const open = debts.filter((debt) => debt.status !== PersonalDebtStatus.CANCELLED);
    const requested = new Map(debtAmounts.map((entry) => [entry.debtId, entry.amountInCents]));
    for (const debtId of requested.keys()) {
        if (!open.some((debt) => debt.id === debtId && debt.isActive)) {
            throw new DebtAmountRejectedError("the debt is not an active debt of the purchase");
        }
    }
    const { purchase } = plan;
    plan.debts = open.map((debt) => {
        const amountInCents = requested.get(debt.id);
        if (amountInCents !== undefined && amountInCents < debt.collectedInCents) {
            throw new InstallmentEditConflictError("amount_below_collected", { debtId: debt.id });
        }
        const after = debt.restatePurchase(
            {
                installmentCount: purchase.totalInstallments,
                charged: purchase.paidInstallments,
                advanced: purchase.advancedInstallments,
                amountInCents,
            },
            at,
        );
        return { before: debt, after };
    });
    const owed = plan.debts.reduce((sum, { after }) => sum + after.amountInCents, 0);
    plan.debtExcessInCents = Math.max(0, owed - purchase.totalAmount.amountInCents);
}

export function changesAmounts(purchase: InstallmentPurchase, request: InstallmentEditRequest): boolean {
    const { totalAmountInCents, totalInstallments } = request;
    return (
        (totalAmountInCents !== undefined && totalAmountInCents !== purchase.totalAmount.amountInCents) ||
        (totalInstallments !== undefined && totalInstallments !== purchase.totalInstallments)
    );
}

// Trabaja sobre copias: la simulación y la escritura comparten el mismo resultado.
export function planInstallmentEdit(input: {
    purchase: InstallmentPurchase;
    account: Account;
    movements: readonly Movement[];
    debts: readonly PersonalDebt[];
    request: InstallmentEditRequest;
    now: Date;
    zone: string;
}): InstallmentEditPlan {
    const { request, movements, zone } = input;
    const purchase = input.purchase.clone();
    const plan: InstallmentEditPlan = {
        changed: false,
        amountsChanged: changesAmounts(purchase, request),
        purchase,
        account: input.account.clone(),
        saved: [],
        removed: [],
        changes: { adjusted: [], removed: [], created: [] },
        debts: [],
        debtExcessInCents: 0,
        cardDebtChangeInCents: 0,
        shifts: [],
        events: [],
    };
    const rewrite: Rewrite = {
        description: request.description === purchase.description ? undefined : request.description,
        category: request.category === purchase.category ? undefined : request.category,
    };
    if (rewrite.description !== undefined) purchase.describe(rewrite.description);
    if (rewrite.category !== undefined) purchase.categorize(rewrite.category);

    if (plan.amountsChanged) {
        restateAmounts(plan, movements, {
            totalInCents: request.totalAmountInCents ?? purchase.totalAmount.amountInCents,
            installments: request.totalInstallments ?? purchase.totalInstallments,
            rewrite,
            today: todayIn(input.now, zone),
            zone,
        });
    } else {
        rewriteTexts(plan, movements, rewrite);
    }

    const debtAmounts = request.debtAmounts ?? [];
    if (plan.amountsChanged || debtAmounts.length > 0) restateDebts(plan, input.debts, debtAmounts, input.now);

    plan.changed =
        plan.amountsChanged ||
        rewrite.description !== undefined ||
        rewrite.category !== undefined ||
        plan.debts.some(({ before, after }) => before !== after);
    return plan;
}
