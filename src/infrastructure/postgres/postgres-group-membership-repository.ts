import { IsNull, Not } from "typeorm";
import type { GroupMembership } from "../../domain/entities/group-membership.js";
import type { GroupRole } from "../../domain/enums.js";
import type {
    GroupMembershipSummary,
    IGroupMembershipRepository,
} from "../../domain/repositories/group-membership-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toMembership, toMembershipRow } from "./row-mappers.js";
import { groupMembershipSchema, userSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresGroupMembershipRepository extends PostgresRepository implements IGroupMembershipRepository {
    find(groupId: string, userId: string): Promise<GroupMembership | null> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(groupMembershipSchema)
                .findOne({ where: { grupo_id: groupId, usuario_id: userId } });
            return row ? toMembership(row) : null;
        });
    }

    findByGroup(groupId: string): Promise<GroupMembership[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(groupMembershipSchema)
                .createQueryBuilder("m")
                .where("m.grupo_id = :groupId", { groupId })
                .orderBy("m.seq", "ASC")
                .getMany();
            return rows.map(toMembership);
        });
    }

    findByUser(userId: string): Promise<GroupMembership[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(groupMembershipSchema)
                .createQueryBuilder("m")
                .where("m.usuario_id = :userId", { userId })
                .orderBy("m.seq", "ASC")
                .getMany();
            return rows.map(toMembership);
        });
    }

    summarizeByGroups(groupIds: readonly string[], userId: string): Promise<Map<string, GroupMembershipSummary>> {
        const wellFormed = groupIds.filter(isUuid);
        if (wellFormed.length === 0) return Promise.resolve(new Map<string, GroupMembershipSummary>());
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(groupMembershipSchema)
                .createQueryBuilder("m")
                .select("m.grupo_id", "groupId")
                .addSelect("COUNT(*)::int", "memberCount")
                .addSelect("MAX(m.rol) FILTER (WHERE m.usuario_id = :userId)", "myRole")
                .where("m.grupo_id IN (:...groupIds)", { groupIds: wellFormed })
                .setParameter("userId", isUuid(userId) ? userId : null)
                .groupBy("m.grupo_id")
                .getRawMany<{ groupId: string; memberCount: number; myRole: GroupRole | null }>();
            return new Map(rows.map(({ groupId, memberCount, myRole }) => [groupId, { memberCount, myRole }]));
        });
    }

    findActive(groupId: string, userId: string): Promise<GroupMembership | null> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            const deleted = await this.manager
                .getRepository(userSchema)
                .exists({ where: { id: userId, deleted_at: Not(IsNull()) } });
            return deleted ? null : this.find(groupId, userId);
        });
    }

    save(membership: GroupMembership): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .getRepository(groupMembershipSchema)
                .upsert(toMembershipRow(membership), ["grupo_id", "usuario_id"]);
        });
    }

    insert(membership: GroupMembership): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(groupMembershipSchema).insert(toMembershipRow(membership));
        });
    }

    remove(groupId: string, userId: string): Promise<void> {
        if (!isUuid(groupId) || !isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(groupMembershipSchema).delete({ grupo_id: groupId, usuario_id: userId });
        });
    }
}
