import { IsNull, MoreThan } from "typeorm";
import type { HouseholdInvitation } from "../../domain/entities/household-invitation.js";
import type { IHouseholdInvitationRepository } from "../../domain/repositories/household-invitation-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toHouseholdInvitation, toHouseholdInvitationRow } from "./row-mappers.js";
import { householdInvitationSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresHouseholdInvitationRepository
    extends PostgresRepository
    implements IHouseholdInvitationRepository
{
    insert(invitation: HouseholdInvitation): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(householdInvitationSchema).insert(toHouseholdInvitationRow(invitation));
        });
    }

    findByCodeHash(codeHash: string): Promise<HouseholdInvitation | null> {
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(householdInvitationSchema)
                .findOne({ where: { codigo_hash: codeHash } });
            return row ? toHouseholdInvitation(row) : null;
        });
    }

    findById(id: string): Promise<HouseholdInvitation | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(householdInvitationSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toHouseholdInvitation(row) : null;
        });
    }

    findPendingByGroup(groupId: string, now: Date): Promise<HouseholdInvitation[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(householdInvitationSchema).find({
                where: { grupo_id: groupId, usada_en: IsNull(), revocada_en: IsNull(), expira_en: MoreThan(now) },
                order: { creada_en: "DESC", id: "DESC" },
            });
            return rows.map(toHouseholdInvitation);
        });
    }

    save(invitation: HouseholdInvitation): Promise<void> {
        return this.guard(async () => {
            const { id, ...changes } = toHouseholdInvitationRow(invitation);
            await this.manager.getRepository(householdInvitationSchema).update({ id }, changes);
        });
    }
}
