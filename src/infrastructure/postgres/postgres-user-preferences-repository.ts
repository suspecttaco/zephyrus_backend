import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import { UserPreferences, type ReminderSettings } from "../../domain/entities/user-preferences.js";
import type { IUserPreferencesRepository } from "../../domain/repositories/user-preferences-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toUserPreferences, toUserPreferencesRow } from "./row-mappers.js";
import { userPreferencesSchema, userSchema } from "./schemas/index.js";
import type { UserPreferencesRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresUserPreferencesRepository extends PostgresRepository implements IUserPreferencesRepository {
    findByUser(userId: string): Promise<UserPreferences> {
        const id = userId.toLowerCase();
        if (!isUuid(id)) return Promise.resolve(UserPreferences.empty(id));
        return this.guard(async () => {
            const row = await this.manager.getRepository(userPreferencesSchema).findOne({ where: { user_id: id } });
            return row ? toUserPreferences(row) : UserPreferences.empty(id);
        });
    }

    findTimeZones(userIds: readonly string[]): Promise<Map<string, string>> {
        return this.findStored(userIds).then((stored) => {
            const zones = new Map<string, string>();
            for (const preferences of stored) {
                const zone = preferences.explicit.timeZone;
                if (zone !== undefined) zones.set(preferences.userId, zone);
            }
            return zones;
        });
    }

    findReminderSettings(userIds: readonly string[]): Promise<Map<string, ReminderSettings>> {
        return this.findStored(userIds).then(
            (stored) => new Map(stored.map((preferences) => [preferences.userId, preferences.reminderSettings()])),
        );
    }

    private findStored(userIds: readonly string[]): Promise<UserPreferences[]> {
        const ids = [...new Set(userIds.map((id) => id.toLowerCase()).filter(isUuid))];
        if (ids.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(userPreferencesSchema)
                .createQueryBuilder("p")
                .where("p.user_id = ANY(:ids)", { ids })
                .getMany();
            return rows.map(toUserPreferences);
        });
    }

    // Se bloquea la fila de `users`, no la de preferencias: así dos PATCH del mismo usuario se serializan aunque aún no
    // exista fila de preferencias, y una baja concurrente espera a que esta transacción termine (o la antecede y da null).
    lockForUpdate(userId: string): Promise<UserPreferences | null> {
        const id = userId.toLowerCase();
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const owner = await this.manager
                .getRepository(userSchema)
                .createQueryBuilder("u")
                .select("u.id", "id")
                .where("u.id = :id AND u.deleted_at IS NULL", { id })
                .setLock("pessimistic_write")
                .getRawOne<{ id: string }>();
            if (!owner) return null;
            const row = await this.manager.getRepository(userPreferencesSchema).findOne({ where: { user_id: id } });
            return row ? toUserPreferences(row) : UserPreferences.empty(id);
        });
    }

    save(preferences: UserPreferences): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(userPreferencesSchema)
                // El tipo recursivo de TypeORM no admite el JSON abierto de la columna jsonb.
                .values(toUserPreferencesRow(preferences) as QueryDeepPartialEntity<UserPreferencesRow>)
                .orUpdate(["preferences", "updated_at"], ["user_id"])
                .execute();
        });
    }

    deleteByUser(userId: string): Promise<void> {
        const id = userId.toLowerCase();
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(userPreferencesSchema).delete({ user_id: id });
        });
    }
}
