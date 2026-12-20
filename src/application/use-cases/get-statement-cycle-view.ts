import { addDays, civilToIso, daysBetween, type CivilDate } from "../../domain/civil-date.js";
import { nextCutOffDate, previousCutOffDate } from "../../domain/card-cutoff.js";
import type { Account } from "../../domain/entities/account.js";
import type { Movement } from "../../domain/entities/movement.js";
import { AccountType } from "../../domain/enums.js";
import { BusinessConflictError, FieldValidationError, NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { IPersonalDebtRepository } from "../../domain/repositories/personal-debt-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { IRecurringPaymentRepository } from "../../domain/repositories/recurring-payment-repository.js";
import {
    indexActiveDebts,
    owedOnCharge,
    owedOnInstallment,
    ownShareOf,
    type DebtIndex,
} from "../../domain/own-vs-owed.js";
import { compareCivil, occurrencesBetween } from "../../domain/recurring-schedule.js";
import {
    adjacentCycles,
    cycleRange,
    isCutOffDate,
    type CycleAccount,
    type CycleRange,
} from "../../domain/statement-cycle.js";
import { statementCutOffFor } from "../../domain/statement-cutoff.js";
import { closedStatementOf, statementPayableOf } from "../../domain/statement-payable.js";
import { todayIn } from "../business-date.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { startOfCivilDay } from "../month-range.js";
import { scheduledInstallmentCharges } from "../installment-projection.js";
import { safeSum } from "../safe-sum.js";
import { postingInfo, type Posting } from "../posting-info.js";
import type { RequestContext } from "../request-context.js";
import { cycleOfMovement, effectiveDateOf } from "../statement-cycle.js";
import { classifyCardMovement, loadStatementActivity, MAX_STATEMENT_MOVEMENTS } from "../statement-activity.js";

export const CYCLES_BACK = 24;
export const CYCLES_FORWARD = 12;
export const MAX_CYCLE_MOVEMENTS = 5000;
// Un movimiento puede asentarse hasta 30 días después de su fecha de pago (MAX_POSTING_DELAY_DAYS).
const BAND_LOOKBACK_DAYS = 30;

export type CycleStatus = "CLOSED" | "CURRENT" | "FUTURE";

export interface ProjectedItem {
    kind: "INSTALLMENT" | "RECURRING_PAYMENT";
    sourceId: string;
    description: string;
    date: CivilDate;
    amountInCents: number;
    installmentNumber: number | null;
    totalInstallments: number | null;
    occurrenceStatus: "OVERDUE" | "UPCOMING" | null;
    owedToMeInCents: number;
}

export interface CycleTotals {
    chargesInCents: number;
    chargesCount: number;
    creditsInCents: number;
    creditsCount: number;
    projectedInCents: number;
    projectedCount: number;
    cycleTotalInCents: number;
    owedFromChargesInCents: number;
    owedFromProjectedInCents: number;
    owedToMeInCents: number;
    ownShareInCents: number | null;
    statementBalanceInCents: number | null;
    statementPaidInCents: number | null;
    payableInCents: number | null;
}

export interface CycleMovement {
    movement: Movement;
    posting: Posting;
}

export interface StatementCycleView {
    account: Account;
    accountNames: ReadonlyMap<string, string>;
    cycle: CycleRange & { paymentDueDate: CivilDate | null; status: CycleStatus };
    previous: CivilDate | null;
    next: CivilDate | null;
    totals: CycleTotals;
    projected: ProjectedItem[];
    items: CycleMovement[];
    total: number;
}

function sameDay(a: CivilDate, b: CivilDate): boolean {
    return compareCivil(a, b) === 0;
}

function hasCycle(account: Account): account is Account & CycleAccount {
    return account.type === AccountType.CREDIT && account.cutOffDay !== null;
}

export class GetStatementCycleView {
    constructor(
        private readonly accountRepository: Pick<IAccountRepository, "findByUser">,
        private readonly movementRepository: Pick<IMovementRepository, "findByAccountsInBand">,
        private readonly installmentPurchaseRepository: Pick<IInstallmentPurchaseRepository, "findActiveByAccounts">,
        private readonly recurringPaymentRepository: Pick<
            IRecurringPaymentRepository,
            "findAllByUser" | "findConfirmedOccurrences"
        >,
        private readonly personalDebtRepository: Pick<IPersonalDebtRepository, "findActiveByCreditor">,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        context: RequestContext;
        accountId: string;
        cutOffDate?: CivilDate;
        page: number;
        limit: number;
    }): Promise<StatementCycleView> {
        const owner = input.context.ownerUserId;
        const accounts = await this.accountRepository.findByUser(owner);
        const card = accounts.find((account) => account.id === input.accountId);
        if (card === undefined) throw new NotFoundError("account not found");
        if (!hasCycle(card)) throw new BusinessConflictError("account has no statement cycle");

        const zone = await this.zones.forUser(owner);
        const today = todayIn(this.now(), zone);
        const current = this.currentCycle(card, today);
        const cutOffDate = input.cutOffDate ?? current;
        const window = this.navigationWindow(card, current);
        this.assertNavigable(card, cutOffDate, window);

        const range = cycleRange(card, cutOffDate);
        const [real, scheduled, debts] = await Promise.all([
            this.realMovements(card, range, zone),
            this.projectedItems(card, owner, range, today),
            this.personalDebtRepository.findActiveByCreditor(owner),
        ]);
        const index = indexActiveDebts(debts.filter((debt) => debt.creditorAccountId === card.id));
        const projected = scheduled.map((item) => ({
            ...item,
            owedToMeInCents:
                item.kind === "INSTALLMENT" && item.installmentNumber !== null
                    ? owedOnInstallment(index, item.sourceId, item.installmentNumber, item.amountInCents)
                    : 0,
        }));
        const delta = compareCivil(cutOffDate, current);
        const status: CycleStatus = delta < 0 ? "CLOSED" : delta === 0 ? "CURRENT" : "FUTURE";
        const totals = {
            ...this.totals(
                card,
                real.map((entry) => entry.movement),
                projected,
                index,
                status,
            ),
            ...(await this.closedStatementTotals(card, cutOffDate, today, zone)),
        };

        const ordered = [...real].sort(
            (a, b) =>
                compareCivil(b.effective, a.effective) ||
                b.movement.date.getTime() - a.movement.date.getTime() ||
                (a.movement.id < b.movement.id ? 1 : a.movement.id > b.movement.id ? -1 : 0),
        );
        const start = (input.page - 1) * input.limit;
        const items = ordered
            .slice(start, start + input.limit)
            .map(({ movement }) => ({ movement, posting: postingInfo(movement, card, today, zone) }));

        const adjacent = adjacentCycles(card, cutOffDate);
        return {
            account: card,
            accountNames: new Map(accounts.map((account) => [account.id, account.name])),
            cycle: {
                ...range,
                paymentDueDate: card.paymentDueDays === null ? null : addDays(cutOffDate, card.paymentDueDays),
                status,
            },
            previous: compareCivil(adjacent.previous, window.earliest) >= 0 ? adjacent.previous : null,
            next: compareCivil(adjacent.next, window.latest) <= 0 ? adjacent.next : null,
            totals,
            projected,
            items,
            total: real.length,
        };
    }

    private async closedStatementTotals(
        card: Account & CycleAccount,
        cutOffDate: CivilDate,
        today: CivilDate,
        zone: string,
    ): Promise<Pick<CycleTotals, "statementBalanceInCents" | "statementPaidInCents" | "payableInCents">> {
        const none = { statementBalanceInCents: null, statementPaidInCents: null, payableInCents: null };
        if (!sameDay(cutOffDate, closedStatementOf(card, today).cutOffDate)) return none;
        const activity = (
            await loadStatementActivity(this.movementRepository, [card], today, zone, MAX_STATEMENT_MOVEMENTS)
        )?.get(card.id);
        if (activity === undefined) return none;
        const payable = statementPayableOf({ balanceInCents: card.currentBalance.amountInCents, ...activity });
        return {
            statementBalanceInCents: payable.statementBalanceInCents,
            statementPaidInCents: payable.statementPaidInCents,
            payableInCents: payable.payableInCents,
        };
    }

    private currentCycle(card: CycleAccount, today: CivilDate): CivilDate {
        const cycle = statementCutOffFor(card, today);
        if (cycle === null) throw new Error("a card with cutOffDay always has a statement cycle");
        return cycle.cutOffDate;
    }

    private navigationWindow(card: CycleAccount, current: CivilDate): { earliest: CivilDate; latest: CivilDate } {
        let earliest = current;
        for (let step = 0; step < CYCLES_BACK; step += 1) earliest = previousCutOffDate(card.cutOffDay, earliest);
        let latest = current;
        for (let step = 0; step < CYCLES_FORWARD; step += 1) {
            latest = nextCutOffDate(card.cutOffDay, addDays(latest, 1));
        }
        return { earliest, latest };
    }

    private assertNavigable(
        card: CycleAccount,
        cutOffDate: CivilDate,
        window: { earliest: CivilDate; latest: CivilDate },
    ): void {
        if (!isCutOffDate(card, cutOffDate)) {
            throw new FieldValidationError("cutOffDate", "cutOffDate must be a cut-off date of the account");
        }
        if (compareCivil(cutOffDate, window.earliest) < 0 || compareCivil(cutOffDate, window.latest) > 0) {
            throw new FieldValidationError(
                "cutOffDate",
                `cutOffDate must be within ${String(CYCLES_BACK)} cycles back and ${String(CYCLES_FORWARD)} ahead of the current one`,
            );
        }
    }

    private async realMovements(
        card: Account & CycleAccount,
        range: CycleRange,
        zone: string,
    ): Promise<{ movement: Movement; effective: CivilDate }[]> {
        const from = startOfCivilDay(addDays(range.start, -BAND_LOOKBACK_DAYS), zone);
        const toExclusive = startOfCivilDay(addDays(range.endExclusive, 1), zone);
        const band = await this.movementRepository.findByAccountsInBand(
            [card.id],
            from,
            toExclusive,
            MAX_CYCLE_MOVEMENTS + 1,
        );
        if (band.length > MAX_CYCLE_MOVEMENTS) {
            throw new BusinessConflictError("cycle has too many movements to summarize");
        }
        return band
            .filter((movement) => sameDay(cycleOfMovement(card, movement, zone), range.cutOffDate))
            .map((movement) => ({ movement, effective: effectiveDateOf(movement, zone) }));
    }

    private totals(
        card: Account,
        real: readonly Movement[],
        projected: readonly ProjectedItem[],
        index: DebtIndex,
        status: CycleStatus,
    ): Omit<CycleTotals, "statementBalanceInCents" | "statementPaidInCents" | "payableInCents"> {
        const owedOnCharges: number[] = [];
        let chargesInCents = 0;
        let chargesCount = 0;
        let creditsInCents = 0;
        let creditsCount = 0;
        for (const movement of real) {
            const cents = movement.amount.amountInCents;
            const kind = classifyCardMovement(card.id, movement);
            if (kind === "CHARGE") {
                chargesInCents += cents;
                chargesCount += 1;
                owedOnCharges.push(
                    owedOnCharge(index, {
                        movementId: movement.id,
                        amountInCents: cents,
                        installmentPurchaseId: movement.installmentPurchaseId,
                        installmentNumber: movement.installmentNumber,
                    }),
                );
            } else if (kind === "PAYMENT" || kind === "OTHER_CREDIT") {
                creditsInCents += cents;
                creditsCount += 1;
            }
        }
        const projectedInCents = projected.reduce((sum, item) => sum + item.amountInCents, 0);
        const cycleTotalInCents = chargesInCents + projectedInCents;
        const owedFromChargesInCents = safeSum(owedOnCharges);
        const owedFromProjectedInCents = safeSum(projected.map((item) => item.owedToMeInCents));
        const owedToMeInCents = safeSum([owedFromChargesInCents, owedFromProjectedInCents]);
        return {
            chargesInCents,
            chargesCount,
            creditsInCents,
            creditsCount,
            projectedInCents,
            projectedCount: projected.length,
            cycleTotalInCents,
            owedFromChargesInCents,
            owedFromProjectedInCents,
            owedToMeInCents,
            // Un ciclo cerrado no lleva «tu parte»: lo por cobrar es lo pendiente hoy, no lo que se debía entonces.
            ownShareInCents: status === "CLOSED" ? null : ownShareOf(cycleTotalInCents, owedToMeInCents),
        };
    }

    private async projectedItems(
        card: Account & CycleAccount,
        ownerUserId: string,
        range: CycleRange,
        today: CivilDate,
    ): Promise<ProjectedItem[]> {
        const items = [
            ...(await this.projectedInstallments(card, range)),
            ...(await this.projectedRecurring(card, ownerUserId, range, today)),
        ];
        return items.sort(
            (a, b) => compareCivil(a.date, b.date) || (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0),
        );
    }

    private async projectedInstallments(card: Account & CycleAccount, range: CycleRange): Promise<ProjectedItem[]> {
        const purchases = await this.installmentPurchaseRepository.findActiveByAccounts([card.id]);
        return purchases.flatMap((purchase) =>
            scheduledInstallmentCharges(card, purchase, ({ cycle }) => {
                const ahead = compareCivil(cycle, range.cutOffDate);
                return ahead > 0 ? "stop" : ahead === 0 ? "include" : "skip";
            }).map((charge): ProjectedItem => ({
                kind: "INSTALLMENT",
                sourceId: purchase.id,
                description: purchase.description,
                date: charge.chargeDate,
                amountInCents: charge.amountInCents,
                installmentNumber: charge.installmentNumber,
                totalInstallments: charge.totalInstallments,
                occurrenceStatus: null,
                owedToMeInCents: 0,
            })),
        );
    }

    private async projectedRecurring(
        card: Account & CycleAccount,
        ownerUserId: string,
        range: CycleRange,
        today: CivilDate,
    ): Promise<ProjectedItem[]> {
        const payments = (await this.recurringPaymentRepository.findAllByUser(ownerUserId)).filter(
            (payment) => payment.accountId === card.id,
        );
        if (payments.length === 0) return [];
        // La fecha efectiva de una ocurrencia es la ocurrencia más sus días de proceso, así que el rango se corre igual.
        const windows = payments.map((payment) => ({
            payment,
            from: addDays(range.start, -payment.processingDays),
            toExclusive: addDays(range.endExclusive, -payment.processingDays),
        }));
        const earliest = windows.reduce((min, w) => (compareCivil(w.from, min) < 0 ? w.from : min), windows[0].from);
        const latest = windows.reduce(
            (max, w) => (compareCivil(w.toExclusive, max) > 0 ? w.toExclusive : max),
            windows[0].toExclusive,
        );
        const confirmed = await this.recurringPaymentRepository.findConfirmedOccurrences(
            payments.map((payment) => payment.id),
            earliest,
            latest,
        );
        const done = new Set(confirmed.map((entry) => `${entry.paymentId}:${civilToIso(entry.occurrenceDate)}`));
        const items: ProjectedItem[] = [];
        for (const { payment, from, toExclusive } of windows) {
            for (const date of occurrencesBetween(payment.schedule, from, toExclusive)) {
                if (done.has(`${payment.id}:${civilToIso(date)}`)) continue;
                const cycle = statementCutOffFor(card, addDays(date, payment.processingDays));
                if (cycle === null || !sameDay(cycle.cutOffDate, range.cutOffDate)) continue;
                items.push({
                    kind: "RECURRING_PAYMENT",
                    sourceId: payment.id,
                    description: payment.name,
                    date,
                    amountInCents: payment.amount.amountInCents,
                    installmentNumber: null,
                    totalInstallments: null,
                    occurrenceStatus: daysBetween(today, date) < 0 ? "OVERDUE" : "UPCOMING",
                    owedToMeInCents: 0,
                });
            }
        }
        return items;
    }
}
