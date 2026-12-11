export const SESSION_START = new Date("2026-03-03T09:00:00.000Z");

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface SessionClock {
    now: () => Date;
    set: (date: Date) => void;
    advanceSeconds: (seconds: number) => void;
    advanceMinutes: (minutes: number) => void;
    advanceDays: (days: number) => void;
}

export function sessionClock(start: Date = SESSION_START): SessionClock {
    let current = start.getTime();
    const advance = (ms: number): void => {
        current += ms;
    };
    return {
        now: () => new Date(current),
        set: (date) => {
            current = date.getTime();
        },
        advanceSeconds: (seconds) => {
            advance(seconds * SECOND);
        },
        advanceMinutes: (minutes) => {
            advance(minutes * MINUTE);
        },
        advanceDays: (days) => {
            advance(days * DAY);
        },
    };
}

export const DAY_MS = DAY;
export const HOUR_MS = HOUR;
export const MINUTE_MS = MINUTE;
export const SECOND_MS = SECOND;

export function sequentialTokens(): () => string {
    let counter = 0;
    return () => {
        counter += 1;
        return String(counter).padStart(43, "A");
    };
}
