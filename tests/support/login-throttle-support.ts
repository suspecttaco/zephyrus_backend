import type { LoginAttemptStore } from "../../src/application/login-attempt-store.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import {
    INCREMENT_SCRIPT,
    READ_SCRIPT,
    REMOVE_SCRIPT,
} from "../../src/infrastructure/security/redis-login-attempt-store.js";

export interface ManualClock {
    now: () => number;
    advance: (ms: number) => void;
}

export function manualClock(start = 1_000_000): ManualClock {
    let current = start;
    return {
        now: () => current,
        advance: (ms) => {
            current += ms;
        },
    };
}

export interface FakeRedis extends Pick<RedisConnection, "eval" | "state"> {
    keys: Map<string, { value: number; expiresAt: number | undefined }>;
    scripts: string[];
    failing: boolean;
    up: boolean;
}

export function fakeRedis(clock: ManualClock): FakeRedis {
    const keys: FakeRedis["keys"] = new Map();
    const live = (key: string): { value: number; expiresAt: number | undefined } | undefined => {
        const entry = keys.get(key);
        if (entry?.expiresAt !== undefined && entry.expiresAt <= clock.now()) {
            keys.delete(key);
            return undefined;
        }
        return entry;
    };
    const pttl = (entry: { expiresAt: number | undefined } | undefined): number =>
        entry === undefined ? -2 : entry.expiresAt === undefined ? -1 : entry.expiresAt - clock.now();
    const redis: FakeRedis = {
        keys,
        scripts: [],
        failing: false,
        up: true,
        state: () => (redis.up ? "up" : "down"),
        eval(script, _numKeys, ...args) {
            if (redis.failing) return Promise.reject(new Error("redis unavailable"));
            redis.scripts.push(script);
            const key = String(args[0]);
            if (script === INCREMENT_SCRIPT) {
                const entry = live(key) ?? { value: 0, expiresAt: undefined };
                entry.value += 1;
                keys.set(key, entry);
                if (entry.value === 1 || pttl(entry) < 0) entry.expiresAt = clock.now() + Number(args[1]);
                return Promise.resolve([entry.value, pttl(entry)]);
            }
            if (script === READ_SCRIPT) {
                const entry = live(key);
                return Promise.resolve([entry?.value ?? 0, pttl(entry)]);
            }
            if (script === REMOVE_SCRIPT) return Promise.resolve(keys.delete(key) ? 1 : 0);
            return Promise.reject(new Error("unknown script"));
        },
    };
    return redis;
}

export function failingStore(): LoginAttemptStore {
    const fail = (): Promise<never> => Promise.reject(new Error("store failure"));
    return { read: fail, increment: fail, remove: fail };
}
