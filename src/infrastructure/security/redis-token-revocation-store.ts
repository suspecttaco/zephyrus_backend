import type { TokenRevocationStore } from "../../application/token-revocation-store.js";
import type { RedisConnection } from "../connections/redis-connection.js";

export const REVOKED_KEY_PREFIX = "auth:revoked:";

// NX conserva la primera revocacion: repetir el logout nunca acorta ni alarga el TTL.
export const REVOKE_SCRIPT = `return redis.call('SET', KEYS[1], '1', 'NX', 'PX', ARGV[1]) and 1 or 0`;

export const CHECK_SCRIPT = `return redis.call('EXISTS', KEYS[1])`;

export class RedisTokenRevocationStore implements TokenRevocationStore {
    constructor(private readonly redis: Pick<RedisConnection, "eval">) {}

    async revoke(tokenId: string, ttlMs: number): Promise<void> {
        await this.redis.eval(REVOKE_SCRIPT, 1, `${REVOKED_KEY_PREFIX}${tokenId}`, Math.ceil(ttlMs));
    }

    async isRevoked(tokenId: string): Promise<boolean> {
        const reply = await this.redis.eval(CHECK_SCRIPT, 1, `${REVOKED_KEY_PREFIX}${tokenId}`);
        if (reply === 1) return true;
        if (reply === 0) return false;
        throw new Error("unexpected redis reply");
    }
}
