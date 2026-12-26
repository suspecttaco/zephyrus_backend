import { civilToIso, daysBetween, addDays, type CivilDate } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import type { Movement } from "../domain/entities/movement.js";
import { AccountType } from "../domain/enums.js";
import { DomainValidationError, FieldValidationError } from "../domain/errors.js";
import { statementCutOffFor } from "../domain/statement-cutoff.js";
import { todayIn } from "./business-date.js";

export const MAX_POSTING_DELAY_DAYS = 30;

export type PostingStatus = "IN_PROCESS" | "POSTED";

export interface StatementInfo {
    cutOffDate: string;
    paymentDueDate: string | null;
    paidDateCutOffDate: string;
    shiftedToNextCycle: boolean;
}

export interface Posting {
    status: PostingStatus;
    paidDate: string;
    postedDate: string;
    statement: StatementInfo | null;
}

export function statementInfo(
    account: Pick<Account, "type" | "cutOffDay" | "cutOffDayPurchaseCycle" | "paymentDueDays">,
    paidDate: CivilDate,
    postedDate: CivilDate,
): StatementInfo | null {
    if (account.type !== AccountType.CREDIT) return null;
    const posted = statementCutOffFor(account, postedDate);
    const paid = statementCutOffFor(account, paidDate);
    if (posted === null || paid === null) return null;
    return {
        cutOffDate: civilToIso(posted.cutOffDate),
        paymentDueDate: posted.paymentDueDate === null ? null : civilToIso(posted.paymentDueDate),
        paidDateCutOffDate: civilToIso(paid.cutOffDate),
        shiftedToNextCycle: daysBetween(paid.cutOffDate, posted.cutOffDate) > 0,
    };
}

export function postingInfo(
    movement: Pick<Movement, "date" | "postedDate">,
    account: Pick<Account, "type" | "cutOffDay" | "cutOffDayPurchaseCycle" | "paymentDueDays">,
    today: CivilDate,
    timeZone: string,
): Posting {
    const paidDate = todayIn(movement.date, timeZone);
    const postedDate = movement.postedDate ?? paidDate;
    return {
        status: daysBetween(today, postedDate) > 0 ? "IN_PROCESS" : "POSTED",
        paidDate: civilToIso(paidDate),
        postedDate: civilToIso(postedDate),
        statement: statementInfo(account, paidDate, postedDate),
    };
}

// El rango depende del día civil de `date` en la zona del usuario, por eso vive aquí y no en el dominio.
export function assertPostedDateRange(date: Date, postedDate: CivilDate | null | undefined, timeZone: string): void {
    if (postedDate === null || postedDate === undefined) return;
    const delay = daysBetween(todayIn(date, timeZone), postedDate);
    if (delay < 0) throw new DomainValidationError("postedDate cannot precede the payment date");
    if (delay > MAX_POSTING_DELAY_DAYS) {
        throw new DomainValidationError(
            `postedDate cannot be more than ${String(MAX_POSTING_DELAY_DAYS)} days after the payment date`,
        );
    }
}

export function assertPurchasePostingRange(
    startDate: Date,
    postedDate: CivilDate | null | undefined,
    timeZone: string,
): void {
    if (postedDate === null || postedDate === undefined) return;
    const offset = daysBetween(todayIn(startDate, timeZone), postedDate);
    if (Math.abs(offset) <= MAX_POSTING_DELAY_DAYS) return;
    const side = offset < 0 ? "before" : "after";
    throw new FieldValidationError(
        "postedDate",
        `postedDate cannot be more than ${String(MAX_POSTING_DELAY_DAYS)} days ${side} the purchase date`,
    );
}

export function defaultPostedDate(date: Date, processingDays: number, timeZone: string): CivilDate | null {
    return processingDays === 0 ? null : addDays(todayIn(date, timeZone), processingDays);
}
