import type { ReminderSettings, UserPreferences } from "../entities/user-preferences.js";

export interface IUserPreferencesRepository {
    // Vacío si el usuario no guardó nada; nunca null.
    findByUser(userId: string): Promise<UserPreferences>;
    // Bloquea al usuario hasta confirmar la unidad de trabajo, también cuando aún no hay fila; null si no existe.
    lockForUpdate(userId: string): Promise<UserPreferences | null>;
    // Solo los usuarios con zona explícita válida; los demás usan DEFAULT_TIME_ZONE. Una consulta por tanda.
    findTimeZones(userIds: readonly string[]): Promise<Map<string, string>>;
    // Solo los usuarios con algo guardado; los demás usan DEFAULT_REMINDER_SETTINGS. Una consulta por tanda.
    findReminderSettings(userIds: readonly string[]): Promise<Map<string, ReminderSettings>>;
    save(preferences: UserPreferences): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
}
