import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import { CHECK_SCRIPT, REVOKE_SCRIPT } from "../../src/infrastructure/security/redis-token-revocation-store.js";

export interface FakeRevocationRedis extends Pick<RedisConnection, "eval" | "state"> {
    keys: Map<string, number>;
    up: boolean;
    failure: Error | undefined;
    now: () => number;
}

export function fakeRevocationRedis(now: () => number = Date.now): FakeRevocationRedis {
    const redis: FakeRevocationRedis = {
        keys: new Map(),
        up: true,
        failure: undefined,
        now,
        state: () => (redis.up ? "up" : "down"),
        eval(script, _numKeys, ...args) {
            if (!redis.up) return Promise.reject(new Error("redis not ready"));
            if (redis.failure) return Promise.reject(redis.failure);
            const key = String(args[0]);
            const expiresAt = redis.keys.get(key);
            const live = expiresAt !== undefined && expiresAt > redis.now();
            if (script === REVOKE_SCRIPT) {
                if (!live) redis.keys.set(key, redis.now() + Number(args[1]));
                return Promise.resolve(1);
            }
            if (script === CHECK_SCRIPT) return Promise.resolve(live ? 1 : 0);
            return Promise.reject(new Error("unknown script"));
        },
    };
    return redis;
}
