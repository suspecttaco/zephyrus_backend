import { daysBetween, parseCivilIso, type CivilDate } from "../domain/civil-date.js";
import { FieldValidationError } from "../domain/errors.js";
import { todayIn } from "./business-date.js";
import type { TimeZoneResolver } from "./time-zone-resolver.js";

export async function requireUpcomingDueDate(
    zones: TimeZoneResolver,
    userId: string,
    raw: string,
    now: Date,
): Promise<CivilDate> {
    const date = parseCivilIso(raw);
    const today = todayIn(now, await zones.forUser(userId));
    if (date === null || daysBetween(today, date) < 0) {
        throw new FieldValidationError("dueDate", "dueDate must be today or later");
    }
    return date;
}
