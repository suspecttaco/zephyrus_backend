import { UserPreferences, type ReminderSettings } from "../../domain/entities/user-preferences.js";
import type { IUserPreferencesRepository } from "../../domain/repositories/user-preferences-repository.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

export class InMemoryUserPreferencesRepository implements IUserPreferencesRepository, SnapshotCapable {
    // UserPreferences es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<UserPreferences>();

    constructor(private readonly users: Pick<IUserRepository, "findById">) {}

    findByUser(userId: string): Promise<UserPreferences> {
        const id = userId.toLowerCase();
        return Promise.resolve(this.store.get(id) ?? UserPreferences.empty(id));
    }

    // La exclusión la da MemoryUnitOfWork, que ejecuta una transacción a la vez.
    async lockForUpdate(userId: string): Promise<UserPreferences | null> {
        const id = userId.toLowerCase();
        const owner = await this.users.findById(id);
        if (!owner || owner.isDeleted()) return null;
        return this.findByUser(id);
    }

    findTimeZones(userIds: readonly string[]): Promise<Map<string, string>> {
        const zones = new Map<string, string>();
        for (const userId of userIds) {
            const id = userId.toLowerCase();
            const zone = this.store.get(id)?.explicit.timeZone;
            if (zone !== undefined) zones.set(id, zone);
        }
        return Promise.resolve(zones);
    }

    findReminderSettings(userIds: readonly string[]): Promise<Map<string, ReminderSettings>> {
        const settings = new Map<string, ReminderSettings>();
        for (const userId of userIds) {
            const id = userId.toLowerCase();
            const preferences = this.store.get(id);
            if (preferences !== undefined) settings.set(id, preferences.reminderSettings());
        }
        return Promise.resolve(settings);
    }

    save(preferences: UserPreferences): Promise<void> {
        this.store.set(preferences.userId, preferences);
        return Promise.resolve();
    }

    deleteByUser(userId: string): Promise<void> {
        this.store.remove(userId.toLowerCase());
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
