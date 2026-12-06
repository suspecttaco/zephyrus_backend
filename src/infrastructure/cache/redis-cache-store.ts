import type { CacheGuard, CacheStore } from "../../application/cache-store.js";
import type { RedisConnection } from "../connections/redis-connection.js";
import { EPOCH_KEY, versionKey } from "./cache-key.js";
import { newToken } from "./memory-cache-store.js";

// Cada script crea o renueva el TTL en el mismo paso: una clave sin TTL no puede existir aunque el proceso muera a medias.
export const TOKEN_SCRIPT = `local e = redis.call('GET', KEYS[2])
if not e then redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[1]); e = ARGV[2] end
local v = redis.call('GET', KEYS[1])
if not v then redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[1]); v = ARGV[2]
else redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
redis.call('PEXPIRE', KEYS[2], ARGV[1])
return e .. ':' .. v`;

export const PUT_SCRIPT = `if (redis.call('GET', KEYS[3]) or '') .. ':' .. (redis.call('GET', KEYS[2]) or '') == ARGV[1] then
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3]); return 1 end
return 0`;

export const GET_SCRIPT = `return redis.call('GET', KEYS[1])`;

export const BUMP_SCRIPT = `redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[1]); return 1`;

export const EPOCH_SCRIPT = `redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[1]); return 1`;

const unexpected = (): Error => new Error("unexpected redis reply");

export class RedisCacheStore implements CacheStore {
    constructor(private readonly redis: Pick<RedisConnection, "eval">) {}

    async token(scope: string, ttlMs: number): Promise<string> {
        const reply = await this.redis.eval(TOKEN_SCRIPT, 2, versionKey(scope), EPOCH_KEY, ttlMs, newToken());
        if (typeof reply !== "string" || reply === "") throw unexpected();
        return reply;
    }

    async get(key: string): Promise<string | undefined> {
        const reply = await this.redis.eval(GET_SCRIPT, 1, key);
        if (reply === null || reply === undefined) return undefined;
        if (typeof reply !== "string") throw unexpected();
        return reply;
    }

    async put(key: string, value: string, ttlMs: number, guard: CacheGuard): Promise<boolean> {
        const reply = await this.redis.eval(
            PUT_SCRIPT,
            3,
            key,
            versionKey(guard.scope),
            EPOCH_KEY,
            guard.token,
            value,
            ttlMs,
        );
        if (reply !== 0 && reply !== 1) throw unexpected();
        return reply === 1;
    }

    async bump(scope: string, ttlMs: number): Promise<void> {
        const reply = await this.redis.eval(BUMP_SCRIPT, 1, versionKey(scope), ttlMs, newToken());
        if (reply !== 1) throw unexpected();
    }

    async bumpEpoch(ttlMs: number): Promise<void> {
        const reply = await this.redis.eval(EPOCH_SCRIPT, 1, EPOCH_KEY, ttlMs, newToken());
        if (reply !== 1) throw unexpected();
    }
}
