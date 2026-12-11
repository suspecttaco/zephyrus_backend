import type { UserPreferences } from "../entities/user-preferences.js";

export interface IUserPreferencesRepository {
    // Vacío si el usuario no guardó nada; nunca null.
    findByUser(userId: string): Promise<UserPreferences>;
    // Bloquea al usuario hasta confirmar la unidad de trabajo, también cuando aún no hay fila; null si no existe.
    lockForUpdate(userId: string): Promise<UserPreferences | null>;
    save(preferences: UserPreferences): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
}
