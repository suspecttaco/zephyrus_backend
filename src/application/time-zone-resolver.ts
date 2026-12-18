import { DEFAULT_TIME_ZONE } from "../domain/time-zone-catalog.js";
import type { IUserPreferencesRepository } from "../domain/repositories/user-preferences-repository.js";

export interface TimeZoneResolver {
    forUser(userId: string): Promise<string>;
    // Trae siempre todos los ids pedidos (en minúsculas), con la zona por defecto donde el usuario no fijó una.
    forUsers(userIds: readonly string[]): Promise<Map<string, string>>;
}

export class PreferencesTimeZoneResolver implements TimeZoneResolver {
    constructor(private readonly preferences: Pick<IUserPreferencesRepository, "findByUser" | "findTimeZones">) {}

    async forUser(userId: string): Promise<string> {
        return (await this.preferences.findByUser(userId)).effective().timeZone;
    }

    async forUsers(userIds: readonly string[]): Promise<Map<string, string>> {
        const ids = [...new Set(userIds.map((id) => id.toLowerCase()))];
        const explicit = ids.length === 0 ? new Map<string, string>() : await this.preferences.findTimeZones(ids);
        return new Map(ids.map((id) => [id, explicit.get(id) ?? DEFAULT_TIME_ZONE]));
    }
}

export function fixedTimeZoneResolver(zone: string = DEFAULT_TIME_ZONE): TimeZoneResolver {
    return {
        forUser: () => Promise.resolve(zone),
        forUsers: (userIds) => Promise.resolve(new Map(userIds.map((id) => [id.toLowerCase(), zone]))),
    };
}
