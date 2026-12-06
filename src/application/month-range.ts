export const BUSINESS_TIME_ZONE = "America/Mexico_City";

export interface MonthFilter {
    year?: number;
    month: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
    let formatter = formatters.get(timeZone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
            second: "numeric",
        });
        formatters.set(timeZone, formatter);
    }
    return formatter;
}

export function wallClockAsUtc(instant: number, timeZone: string): number {
    const parts: Record<string, number> = {};
    for (const part of formatterFor(timeZone).formatToParts(new Date(instant))) {
        if (part.type !== "literal") parts[part.type] = Number(part.value);
    }
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function zoneOffsetAt(instant: number, timeZone: string): number {
    return wallClockAsUtc(instant, timeZone) - Math.floor(instant / 1000) * 1000;
}

// Una pasada basta salvo al cruzar un cambio de horario; la segunda corrige el desfase del instante candidato.
export function startOfCivilDay(
    date: { year: number; month: number; day: number },
    timeZone: string = BUSINESS_TIME_ZONE,
): Date {
    const wallClock = Date.UTC(date.year, date.month - 1, date.day);
    let instant = wallClock - zoneOffsetAt(wallClock, timeZone);
    instant = wallClock - zoneOffsetAt(instant, timeZone);
    return new Date(instant);
}

function startOfMonth(year: number, month: number, timeZone: string): Date {
    return startOfCivilDay({ year, month, day: 1 }, timeZone);
}

function currentYear(now: Date, timeZone: string): number {
    return new Date(wallClockAsUtc(now.getTime(), timeZone)).getUTCFullYear();
}

export function monthOf(instant: Date, timeZone: string = BUSINESS_TIME_ZONE): { year: number; month: number } {
    const wall = new Date(wallClockAsUtc(instant.getTime(), timeZone));
    return { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1 };
}

export function monthRange(
    filter: MonthFilter,
    now: Date,
    timeZone: string = BUSINESS_TIME_ZONE,
): { from: Date; to: Date } {
    if (!Number.isInteger(filter.month) || filter.month < 1 || filter.month > 12) {
        throw new RangeError("month must be an integer between 1 and 12");
    }
    const year = filter.year ?? currentYear(now, timeZone);
    const nextYear = filter.month === 12 ? year + 1 : year;
    const nextMonth = filter.month === 12 ? 1 : filter.month + 1;
    return { from: startOfMonth(year, filter.month, timeZone), to: startOfMonth(nextYear, nextMonth, timeZone) };
}
