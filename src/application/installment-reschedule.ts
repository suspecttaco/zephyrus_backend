import { civilToIso, daysBetween, type CivilDate } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import type { Movement } from "../domain/entities/movement.js";
import { MovementType } from "../domain/enums.js";
import { InstallmentRescheduleError } from "../domain/errors.js";
import type { IMovementRepository } from "../domain/repositories/movement-repository.js";
import { nextCycleOpening } from "../domain/statement-cycle.js";
import { closedStatementOf, statementPayableOf } from "../domain/statement-payable.js";
import { todayIn } from "./business-date.js";
import { createInstallmentCharge, installmentChargeDate, installmentChargedEvent } from "./charge-due-installments.js";
import type { DomainEventDraft } from "./domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "./event-snapshots.js";
import { hasStatementCycle, loadStatementActivity, type StatementCard } from "./statement-activity.js";
import { cycleOfMovement } from "./statement-cycle.js";

export interface MovedCharge {
    installmentNumber: number;
    amountInCents: number;
    from: string;
    to: string;
}

export interface DatedCharge {
    installmentNumber: number;
    amountInCents: number;
    date: string;
}

export interface InstallmentChanges {
    moved: MovedCharge[];
    removed: DatedCharge[];
    created: DatedCharge[];
}

export type StatementWarning = "CLOSED_STATEMENT_CHANGED" | "PAID_STATEMENT_CHANGED";

// Corte al que contaba y al que pasa a contar un cargo; nulo cuando el cargo no existe de ese lado.
export interface CycleShift {
    before: CivilDate | null;
    after: CivilDate | null;
    amountChanged?: boolean;
}

export interface ReschedulePlan {
    changed: boolean;
    purchase: InstallmentPurchase;
    account: Account;
    saved: Movement[];
    removed: Movement[];
    changes: InstallmentChanges;
    shifts: CycleShift[];
    events: DomainEventDraft[];
}

const UNIDENTIFIED = "the charged installments cannot be identified";

const sameDay = (left: CivilDate, right: CivilDate): boolean => daysBetween(left, right) === 0;

export function effectivePostingDate(purchase: InstallmentPurchase, postedDate: CivilDate | null, zone: string) {
    return postedDate ?? todayIn(purchase.startDate, zone);
}

// Los cargos anteriores al número de mensualidad toman, en orden de fecha, los números que ninguno declara.
export function numberCharges(charges: readonly Movement[], paid: number): Map<number, Movement> {
    const numbered = new Map<number, Movement>();
    const unnumbered: Movement[] = [];
    for (const charge of charges) {
        if (charge.installmentNumber === null) unnumbered.push(charge);
        else numbered.set(charge.installmentNumber, charge);
    }
    unnumbered.sort((a, b) => a.date.getTime() - b.date.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
    let next = 1;
    for (const charge of unnumbered) {
        while (numbered.has(next)) next += 1;
        numbered.set(next, charge);
    }
    const complete =
        charges.length === paid && Array.from({ length: paid }, (_, i) => i + 1).every((n) => numbered.has(n));
    if (!complete) throw new InstallmentRescheduleError(UNIDENTIFIED);
    return numbered;
}

// Trabaja sobre copias: la simulación y la escritura comparten el mismo resultado.
export function planReschedule(input: {
    purchase: InstallmentPurchase;
    account: Account;
    movements: readonly Movement[];
    postedDate: CivilDate | null;
    today: CivilDate;
    zone: string;
}): ReschedulePlan {
    const { postedDate, today, zone, movements } = input;
    const purchase = input.purchase.clone();
    const account = input.account.clone();
    const first = effectivePostingDate(purchase, postedDate, zone);
    const plan: ReschedulePlan = {
        changed: false,
        purchase,
        account,
        saved: [],
        removed: [],
        changes: { moved: [], removed: [], created: [] },
        shifts: [],
        events: [],
    };
    if (sameDay(first, effectivePostingDate(purchase, purchase.postedDate, zone))) return plan;

    purchase.assertCanReschedule();
    if (!hasStatementCycle(account)) throw new InstallmentRescheduleError("the card has no cut-off day");
    const total = purchase.totalInstallments;
    const paid = purchase.paidInstallments;
    const charged = numberCharges(
        movements.filter((movement) => movement.type === MovementType.EXPENSE),
        paid,
    );

    const calendar: CivilDate[] = [first];
    let due = 0;
    let date = first;
    while (due < total && daysBetween(date, today) >= 0) {
        due += 1;
        date = nextCycleOpening(account, date);
        calendar.push(date);
    }
    const dateOf = (number: number): CivilDate => {
        while (calendar.length < number) {
            calendar.push(nextCycleOpening(account, calendar[calendar.length - 1] ?? first));
        }
        return calendar[number - 1] ?? first;
    };

    for (const [number, movement] of [...charged].sort(([a], [b]) => a - b)) {
        const previousDate = todayIn(movement.date, zone);
        const previousCycle = cycleOfMovement(account, movement, zone);
        const amountInCents = movement.amount.amountInCents;
        if (number > due) {
            account.unchargeInstallment(movement.amount);
            plan.removed.push(movement);
            plan.changes.removed.push({ installmentNumber: number, amountInCents, date: civilToIso(previousDate) });
            plan.shifts.push({ before: previousCycle, after: null });
            continue;
        }
        const target = dateOf(number);
        const moves = !sameDay(previousDate, target) || movement.billedAtCutOff;
        if (!moves) {
            if (movement.installmentNumber === null) {
                plan.saved.push(movement.rescheduled(movement.date, number));
            }
            continue;
        }
        const moved = movement.rescheduled(installmentChargeDate(target, zone), number);
        plan.saved.push(moved);
        plan.changes.moved.push({
            installmentNumber: number,
            amountInCents,
            from: civilToIso(previousDate),
            to: civilToIso(target),
        });
        plan.shifts.push({ before: previousCycle, after: cycleOfMovement(account, moved, zone) });
    }

    const created: number[] = [];
    for (let number = paid + 1; number <= due; number += 1) {
        const target = dateOf(number);
        const movement = createInstallmentCharge({
            purchase,
            number,
            amountInCents: purchase.monthlyPayment.amountInCents,
            chargeDate: target,
            zone,
        });
        account.chargeReservedInstallment(movement.amount);
        plan.saved.push(movement);
        plan.changes.created.push({
            installmentNumber: number,
            amountInCents: movement.amount.amountInCents,
            date: civilToIso(target),
        });
        plan.shifts.push({ before: null, after: cycleOfMovement(account, movement, zone) });
        created.push(number);
    }

    purchase.reschedule({
        postedDate,
        paidInstallments: due,
        nextChargeDate: due < total ? dateOf(due + 1) : null,
    });
    plan.changed = true;
    const snapshot = installmentPurchaseSnapshot(purchase);
    const stateAfterCharge = (count: number) => ({
        ...snapshot,
        paidInstallments: count,
        nextChargeDate: count < total ? civilToIso(dateOf(count + 1)) : null,
        active: count < total,
    });
    plan.events = created.map((number) =>
        installmentChargedEvent({
            purchase,
            account,
            number,
            before: stateAfterCharge(number - 1),
            after: stateAfterCharge(number),
        }),
    );
    return plan;
}

// `card` es la tarjeta previa al cambio: «cubierto» se mide antes de mover nada.
export async function statementWarnings(input: {
    card: StatementCard;
    shifts: readonly CycleShift[];
    movements: Pick<IMovementRepository, "findByAccountsInBand">;
    today: CivilDate;
    zone: string;
}): Promise<StatementWarning[]> {
    const { card, shifts, today, zone } = input;
    const closed = closedStatementOf(card, today).cutOffDate;
    const isClosed = (cycle: CivilDate | null): boolean => cycle !== null && daysBetween(cycle, closed) >= 0;
    const touchesClosed = shifts.some(
        ({ before, after, amountChanged }) =>
            (amountChanged === true || before === null || after === null || !sameDay(before, after)) &&
            (isClosed(before) || isClosed(after)),
    );
    if (!touchesClosed) return [];
    const activity = (await loadStatementActivity(input.movements, [card], today, zone))?.get(card.id);
    if (activity === undefined) return ["CLOSED_STATEMENT_CHANGED"];
    const statement = statementPayableOf({ balanceInCents: card.currentBalance.amountInCents, ...activity });
    const covered = statement.statementBalanceInCents > 0 && statement.payableInCents === 0;
    return covered ? ["CLOSED_STATEMENT_CHANGED", "PAID_STATEMENT_CHANGED"] : ["CLOSED_STATEMENT_CHANGED"];
}
