import type { RefreshRevocationReason, RefreshSession } from "../../domain/entities/refresh-session.js";
import { BusinessConflictError, NotFoundError } from "../../domain/errors.js";
import type { ActiveFamily, IRefreshSessionRepository } from "../../domain/repositories/refresh-session-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toRefreshSession, toRefreshSessionRow } from "./row-mappers.js";
import { refreshSessionSchema } from "./schemas/index.js";
import type { RefreshSessionRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const NO_CHILD = "NOT EXISTS (SELECT 1 FROM sesiones_refresco child WHERE child.parent_id = s.id)";

export class PostgresRefreshSessionRepository extends PostgresRepository implements IRefreshSessionRepository {
    insert(session: RefreshSession): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(refreshSessionSchema).insert(toRefreshSessionRow(session));
        });
    }

    findByHashForUpdate(tokenHash: string): Promise<RefreshSession | null> {
        if (!HASH_PATTERN.test(tokenHash)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(refreshSessionSchema)
                .createQueryBuilder("s")
                .setLock("pessimistic_write")
                .where("s.token_hash = :tokenHash", { tokenHash })
                .getOne();
            return row ? toRefreshSession(row) : null;
        });
    }

    markUsed(id: string, usedAt: Date): Promise<void> {
        return this.guard(async () => {
            const repository = this.manager.getRepository(refreshSessionSchema);
            const result = await repository
                .createQueryBuilder()
                .update()
                .set({ used_at: usedAt })
                .where("id = :id AND used_at IS NULL", { id })
                .execute();
            if ((result.affected ?? 0) > 0) return;
            if (!(await repository.existsBy({ id }))) throw new NotFoundError("refresh session not found");
            throw new BusinessConflictError("refresh token already used");
        });
    }

    latestOfFamily(familyId: string): Promise<RefreshSession | null> {
        if (!isUuid(familyId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(refreshSessionSchema)
                .createQueryBuilder("s")
                .where("s.family_id = :familyId", { familyId: familyId.toLowerCase() })
                .andWhere(NO_CHILD)
                .orderBy("s.created_at", "DESC")
                .getOne();
            return row ? toRefreshSession(row) : null;
        });
    }

    revokeFamily(familyId: string, reason: RefreshRevocationReason, at: Date): Promise<void> {
        if (!isUuid(familyId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager
                .getRepository(refreshSessionSchema)
                .createQueryBuilder()
                .update()
                .set({ revoked_at: at, revoked_reason: reason })
                .where("family_id = :familyId AND revoked_at IS NULL", { familyId: familyId.toLowerCase() })
                .execute();
        });
    }

    revokeAllForUser(userId: string, reason: RefreshRevocationReason, at: Date): Promise<RefreshSession[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const result = await this.manager
                .getRepository(refreshSessionSchema)
                .createQueryBuilder()
                .update()
                .set({ revoked_at: at, revoked_reason: reason })
                .where("user_id = :userId AND revoked_at IS NULL", { userId: userId.toLowerCase() })
                .returning(["family_id"])
                .execute();
            const raw = result.raw as { family_id: string }[];
            const families = [...new Set(raw.map((row) => row.family_id))];
            if (families.length === 0) return [];
            const rows = await this.manager
                .getRepository(refreshSessionSchema)
                .createQueryBuilder("s")
                .where("s.family_id = ANY(:families)", { families })
                .andWhere(NO_CHILD)
                .getMany();
            return rows.map(toRefreshSession);
        });
    }

    activeFamilies(userId: string, now: Date): Promise<ActiveFamily[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(refreshSessionSchema)
                .createQueryBuilder("s")
                .where("s.user_id = :userId", { userId: userId.toLowerCase() })
                .andWhere("s.revoked_at IS NULL AND s.expires_at > :now", { now })
                .andWhere(NO_CHILD)
                .orderBy("s.family_started_at", "ASC")
                .addOrderBy("s.family_id", "ASC")
                .getMany();
            return rows.map((row: RefreshSessionRow) => ({
                familyId: row.family_id,
                startedAt: row.family_started_at,
            }));
        });
    }

    findByAccessTokenId(userId: string, accessTokenId: string): Promise<RefreshSession | null> {
        if (!isUuid(userId) || !isUuid(accessTokenId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(refreshSessionSchema)
                .findOneBy({ user_id: userId.toLowerCase(), access_token_id: accessTokenId.toLowerCase() });
            return row ? toRefreshSession(row) : null;
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(refreshSessionSchema).delete({ user_id: userId.toLowerCase() });
        });
    }

    deleteExpired(before: Date, limit: number, userId?: string): Promise<number> {
        if (userId !== undefined && !isUuid(userId)) return Promise.resolve(0);
        return this.guard(async () => {
            // SKIP LOCKED: una purga no debe esperar a una renovación que sostiene la fila.
            const scope = userId === undefined ? "" : "AND user_id = :userId";
            const result = await this.manager
                .createQueryBuilder()
                .delete()
                .from(refreshSessionSchema)
                .where(
                    `id IN (SELECT id FROM sesiones_refresco WHERE expires_at < :before ${scope} ORDER BY expires_at, id LIMIT :limit FOR UPDATE SKIP LOCKED)`,
                    { before, limit, userId: userId?.toLowerCase() },
                )
                .execute();
            return result.affected ?? 0;
        });
    }
}
