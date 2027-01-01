import type { Notification } from "../entities/notification.js";
import type { NotificationType } from "../enums.js";
import type { Page, PageQuery } from "./pagination.js";

export interface NotificationReadFilter {
    read?: boolean;
    type?: NotificationType;
}

export interface NotificationSearchQuery extends PageQuery, NotificationReadFilter {
    userId: string;
}

export interface UnnotifiedWindow {
    after: Date;
    before: Date;
    limit: number;
}

// Todo método de la bandeja lleva el usuario: no existe una lectura por id sin dueño, así que ningún caso de uso
// puede devolver por error una notificación ajena. La de una novedad que no está publicada no existe para la bandeja:
// ni se lista, ni cuenta, ni se consulta ni se marca.
export interface INotificationRepository {
    // Idempotente por la clave natural de cada origen (p. ej. (historyEntryId, userId)); devuelve cuántas filas insertó realmente.
    createMany(notifications: Notification[]): Promise<number>;
    deleteByUser(userId: string): Promise<void>;
    deleteByReleaseNote(releaseNoteId: string): Promise<void>;
    findByHouseholdDebts(debtIds: readonly string[]): Promise<Notification[]>;
    // Solo el mensaje: el resto de la notificación no se toca.
    saveMessages(notifications: readonly Notification[]): Promise<void>;
    // Más nueva primero; en empate de instante, la insertada después.
    search(query: NotificationSearchQuery): Promise<Page<Notification>>;
    countUnread(userId: string): Promise<number>;
    findOwned(id: string, userId: string): Promise<Notification | null>;
    markRead(id: string, userId: string, at: Date): Promise<Notification | null>;
    markAllRead(userId: string, at: Date): Promise<number>;
    // Entradas del historial con after <= createdAt < before sin ninguna notificación, en orden cronológico.
    findUnnotifiedEntryIds(window: UnnotifiedWindow): Promise<string[]>;
}
