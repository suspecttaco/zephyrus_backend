import type { AttemptWindow, LoginAttemptStore } from "../../application/login-attempt-store.js";
import type { RedisConnection } from "../connections/redis-connection.js";

// Incremento y expiración en un solo paso: separados, un corte entre INCR y PEXPIRE dejaría una clave sin TTL.
export const INCREMENT_SCRIPT = `local c = redis.call('INCR', KEYS[1])
if c == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { c, redis.call('PTTL', KEYS[1]) }`;

export const READ_SCRIPT = `return { tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1]) }`;

export const REMOVE_SCRIPT = `return redis.call('DEL', KEYS[1])`;

function parseWindow(reply: unknown): AttemptWindow {
    if (!Array.isArray(reply) || reply.length < 2) throw new Error("unexpected redis reply");
    const [count, ttlMs] = reply.map(Number);
    if (!Number.isFinite(count) || !Number.isFinite(ttlMs)) throw new Error("unexpected redis reply");
    return { count, ttlMs };
}

export class RedisLoginAttemptStore implements LoginAttemptStore {
    constructor(private readonly redis: Pick<RedisConnection, "eval">) {}

    async read(key: string): Promise<AttemptWindow> {
        return parseWindow(await this.redis.eval(READ_SCRIPT, 1, key));
    }

    async increment(key: string, windowMs: number): Promise<AttemptWindow> {
        return parseWindow(await this.redis.eval(INCREMENT_SCRIPT, 1, key, windowMs));
    }

    async remove(key: string): Promise<void> {
        await this.redis.eval(REMOVE_SCRIPT, 1, key);
    }
}
