import type { CivilDate } from "../domain/civil-date.js";
import { wallClockAsUtc } from "./month-range.js";

export function todayIn(now: Date, timeZone: string): CivilDate {
    const wall = new Date(wallClockAsUtc(now.getTime(), timeZone));
    return { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate() };
}
