import { addDays, daysBetween, daysInMonth, type CivilDate } from "./civil-date.js";
import { RecurringFrequency } from "./enums.js";
import { DomainValidationError } from "./errors.js";

export interface RecurringSchedule {
    frequency: RecurringFrequency;
    payDay: number;
    payMonth: number | null;
    startDate: CivilDate;
}

// Un tope defensivo: el caso de uso ya limita el rango a 366 días.
const MAX_RANGE_DAYS = 3660;

export function compareCivil(a: CivilDate, b: CivilDate): number {
    return a.year - b.year || a.month - b.month || a.day - b.day;
}

function isoWeekday(date: CivilDate): number {
    const day = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    return day === 0 ? 7 : day;
}

function monthlyCandidate(payDay: number, year: number, month: number): CivilDate {
    return { year, month, day: Math.min(payDay, daysInMonth(year, month)) };
}

function weeklyOnOrAfter(payDay: number, from: CivilDate): CivilDate {
    return addDays(from, (payDay - isoWeekday(from) + 7) % 7);
}

function monthlyOnOrAfter(payDay: number, from: CivilDate): CivilDate {
    const thisMonth = monthlyCandidate(payDay, from.year, from.month);
    if (compareCivil(thisMonth, from) >= 0) return thisMonth;
    const year = from.month === 12 ? from.year + 1 : from.year;
    return monthlyCandidate(payDay, year, from.month === 12 ? 1 : from.month + 1);
}

function yearlyOnOrAfter(payDay: number, payMonth: number, from: CivilDate): CivilDate {
    const thisYear = monthlyCandidate(payDay, from.year, payMonth);
    return compareCivil(thisYear, from) >= 0 ? thisYear : monthlyCandidate(payDay, from.year + 1, payMonth);
}

export function nextOccurrenceOnOrAfter(schedule: RecurringSchedule, date: CivilDate): CivilDate {
    const from = compareCivil(date, schedule.startDate) < 0 ? schedule.startDate : date;
    switch (schedule.frequency) {
        case RecurringFrequency.WEEKLY:
            return weeklyOnOrAfter(schedule.payDay, from);
        case RecurringFrequency.MONTHLY:
            return monthlyOnOrAfter(schedule.payDay, from);
        case RecurringFrequency.YEARLY:
            if (schedule.payMonth === null) throw new DomainValidationError("yearly schedule requires payMonth");
            return yearlyOnOrAfter(schedule.payDay, schedule.payMonth, from);
    }
}

export function isOccurrence(schedule: RecurringSchedule, date: CivilDate): boolean {
    return (
        compareCivil(date, schedule.startDate) >= 0 && compareCivil(nextOccurrenceOnOrAfter(schedule, date), date) === 0
    );
}

export function occurrencesBetween(schedule: RecurringSchedule, from: CivilDate, toExclusive: CivilDate): CivilDate[] {
    if (daysBetween(from, toExclusive) > MAX_RANGE_DAYS) {
        throw new DomainValidationError("occurrence range is too large");
    }
    const found: CivilDate[] = [];
    let cursor = nextOccurrenceOnOrAfter(schedule, from);
    while (compareCivil(cursor, toExclusive) < 0) {
        found.push(cursor);
        cursor = nextOccurrenceOnOrAfter(schedule, addDays(cursor, 1));
    }
    return found;
}
