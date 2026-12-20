import { civilToIso, daysBetween, type CivilDate } from "../domain/civil-date.js";
import { closedStatementOf, statementPayableOf } from "../domain/statement-payable.js";
import type { StatementActivity, StatementCard } from "./statement-activity.js";

export interface StatementInfo {
    statementCutOffDate: string | null;
    statementDueDate: string | null;
    daysUntilStatementDue: number | null;
    statementBalanceInCents: number | null;
    statementPaidInCents: number | null;
    payableInCents: number | null;
    unbilledInCents: number | null;
}

export const NO_STATEMENT_INFO: StatementInfo = {
    statementCutOffDate: null,
    statementDueDate: null,
    daysUntilStatementDue: null,
    statementBalanceInCents: null,
    statementPaidInCents: null,
    payableInCents: null,
    unbilledInCents: null,
};

// Sin actividad (franja desbordada) no se inventa ningún monto ni fecha.
export function statementInfo(
    card: StatementCard,
    today: CivilDate,
    activity: StatementActivity | undefined,
): StatementInfo {
    if (activity === undefined) return NO_STATEMENT_INFO;
    const closed = closedStatementOf(card, today);
    const payable = statementPayableOf({ balanceInCents: card.currentBalance.amountInCents, ...activity });
    return {
        statementCutOffDate: civilToIso(closed.cutOffDate),
        statementDueDate: closed.dueDate === null ? null : civilToIso(closed.dueDate),
        daysUntilStatementDue: closed.dueDate === null ? null : daysBetween(today, closed.dueDate),
        statementBalanceInCents: payable.statementBalanceInCents,
        statementPaidInCents: payable.statementPaidInCents,
        payableInCents: payable.payableInCents,
        unbilledInCents: payable.unbilledInCents,
    };
}
