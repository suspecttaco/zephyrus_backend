import type { AccountToken, AccountTokenPurpose } from "../../domain/entities/account-token.js";
import type { IAccountTokenRepository } from "../../domain/repositories/account-token-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toAccountToken, toAccountTokenRow } from "./row-mappers.js";
import { accountTokenSchema } from "./schemas/index.js";
import type { AccountTokenRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const HASH_PATTERN = /^[0-9a-f]{64}$/;

export class PostgresAccountTokenRepository extends PostgresRepository implements IAccountTokenRepository {
    insert(token: AccountToken): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(accountTokenSchema).insert(toAccountTokenRow(token));
        });
    }

    findByHash(tokenHash: string): Promise<AccountToken | null> {
        if (!HASH_PATTERN.test(tokenHash)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(accountTokenSchema)
                .findOne({ where: { token_hash: tokenHash } });
            return row ? toAccountToken(row) : null;
        });
    }

    consume(tokenHash: string, purpose: AccountTokenPurpose, now: Date): Promise<AccountToken | null> {
        if (!HASH_PATTERN.test(tokenHash)) return Promise.resolve(null);
        return this.guard(async () => {
            const result = await this.manager
                .getRepository(accountTokenSchema)
                .createQueryBuilder()
                .update()
                .set({ used_at: now })
                .where("token_hash = :tokenHash AND purpose = :purpose AND used_at IS NULL AND expires_at > :now", {
                    tokenHash,
                    purpose,
                    now,
                })
                .returning("*")
                .execute();
            const row = (result.raw as AccountTokenRow[]).at(0);
            return row ? toAccountToken(row) : null;
        });
    }

    registerAttempt(
        userId: string,
        purpose: AccountTokenPurpose,
        now: Date,
        maxAttempts: number,
    ): Promise<AccountToken | null> {
        if (!isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            const latest = `SELECT id FROM tokens_cuenta WHERE user_id = :userId AND purpose = :purpose
                AND used_at IS NULL AND expires_at > :now ORDER BY created_at DESC, id DESC LIMIT 1`;
            const result = await this.manager
                .getRepository(accountTokenSchema)
                .createQueryBuilder()
                .update()
                .set({ attempts: () => "attempts + 1" })
                .where(`id = (${latest}) AND used_at IS NULL AND attempts < :maxAttempts`, {
                    userId,
                    purpose,
                    now,
                    maxAttempts,
                })
                .returning("*")
                .execute();
            const row = (result.raw as AccountTokenRow[]).at(0);
            return row ? toAccountToken(row) : null;
        });
    }

    consumeById(id: string, now: Date): Promise<AccountToken | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const result = await this.manager
                .getRepository(accountTokenSchema)
                .createQueryBuilder()
                .update()
                .set({ used_at: now })
                .where("id = :id AND used_at IS NULL AND expires_at > :now", { id, now })
                .returning("*")
                .execute();
            const row = (result.raw as AccountTokenRow[]).at(0);
            return row ? toAccountToken(row) : null;
        });
    }

    invalidate(userId: string, at: Date, purpose?: AccountTokenPurpose): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            const query = this.manager
                .getRepository(accountTokenSchema)
                .createQueryBuilder()
                .update()
                .set({ used_at: at })
                .where("user_id = :userId AND used_at IS NULL", { userId });
            if (purpose !== undefined) query.andWhere("purpose = :purpose", { purpose });
            await query.execute();
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(accountTokenSchema).delete({ user_id: userId });
        });
    }

    deleteExpired(before: Date, limit: number): Promise<number> {
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .delete()
                .from(accountTokenSchema)
                .where(
                    "id IN (SELECT id FROM tokens_cuenta WHERE expires_at < :before ORDER BY expires_at LIMIT :limit FOR UPDATE SKIP LOCKED)",
                    { before, limit },
                )
                .execute();
            return result.affected ?? 0;
        });
    }
}
