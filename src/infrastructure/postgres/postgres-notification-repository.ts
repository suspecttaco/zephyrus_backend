import { In } from "typeorm";
import type { Notification } from "../../domain/entities/notification.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    INotificationRepository,
    NotificationSearchQuery,
    UnnotifiedWindow,
} from "../../domain/repositories/notification-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toNotification, toNotificationRow } from "./row-mappers.js";
import { notificationSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

// `novedad_id` sin calificar resuelve a la tabla exterior: "novedades" no tiene esa columna. El OR impide que el
// planificador lo convierta en un anti-join, que obligaría a ordenar la bandeja en vez de leerla del índice.
const NOT_WITHDRAWN = `("novedad_id" IS NULL OR NOT EXISTS (SELECT 1 FROM "novedades" d WHERE d."id" = "novedad_id" AND d."estado" <> 'PUBLISHED'))`;

export class PostgresNotificationRepository extends PostgresRepository implements INotificationRepository {
    createMany(notifications: Notification[]): Promise<number> {
        if (notifications.length === 0) return Promise.resolve(0);
        return this.guard(async () => {
            // Una sola sentencia: todo o nada, y RETURNING solo devuelve las filas que no chocaron con la unicidad.
            const result = await this.manager
                .createQueryBuilder()
                .insert()
                .into(notificationSchema)
                .values(notifications.map(toNotificationRow))
                .orIgnore()
                .returning("id")
                .updateEntity(false)
                .execute();
            return (result.raw as unknown[]).length;
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(notificationSchema).delete({ usuario_id: userId });
        });
    }

    deleteByReleaseNote(releaseNoteId: string): Promise<void> {
        if (!isUuid(releaseNoteId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(notificationSchema).delete({ novedad_id: releaseNoteId });
        });
    }

    findByHouseholdDebts(debtIds: readonly string[]): Promise<Notification[]> {
        const ids = debtIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(notificationSchema).findBy({ deuda_hogar_id: In(ids) });
            return rows.map(toNotification);
        });
    }

    saveMessages(notifications: readonly Notification[]): Promise<void> {
        return this.guard(async () => {
            for (const notification of notifications) {
                await this.manager
                    .getRepository(notificationSchema)
                    .update({ id: notification.id }, { mensaje: notification.message });
            }
        });
    }

    search(query: NotificationSearchQuery): Promise<Page<Notification>> {
        if (!isUuid(query.userId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(notificationSchema)
                .createQueryBuilder("n")
                .where("n.usuario_id = :userId", { userId: query.userId })
                .andWhere(NOT_WITHDRAWN);
            if (query.read !== undefined) {
                builder.andWhere(query.read ? "n.leida_en IS NOT NULL" : "n.leida_en IS NULL");
            }
            if (query.type !== undefined) builder.andWhere("n.tipo = :type", { type: query.type });
            applyOrder(builder, "n.creado_en", "n.seq", "desc");
            return pageWithTotal(builder, query, toNotification);
        });
    }

    countUnread(userId: string): Promise<number> {
        if (!isUuid(userId)) return Promise.resolve(0);
        return this.guard(() =>
            this.manager
                .getRepository(notificationSchema)
                .createQueryBuilder("n")
                .where("n.usuario_id = :userId AND n.leida_en IS NULL", { userId })
                .andWhere(NOT_WITHDRAWN)
                .getCount(),
        );
    }

    findOwned(id: string, userId: string): Promise<Notification | null> {
        if (!isUuid(id) || !isUuid(userId)) return Promise.resolve(null);
        return this.guard(() => this.loadVisible(id, userId));
    }

    markRead(id: string, userId: string, at: Date): Promise<Notification | null> {
        if (!isUuid(id) || !isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            // COALESCE conserva el primer instante de lectura; la sentencia es atómica ante marcados concurrentes.
            await this.manager
                .createQueryBuilder()
                .update(notificationSchema)
                .set({ leida_en: () => 'COALESCE("leida_en", :readAt)' })
                .where("id = :id AND usuario_id = :userId", { id, userId })
                .andWhere(NOT_WITHDRAWN)
                .setParameter("readAt", at)
                .execute();
            return this.loadVisible(id, userId);
        });
    }

    markAllRead(userId: string, at: Date): Promise<number> {
        if (!isUuid(userId)) return Promise.resolve(0);
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .update(notificationSchema)
                .set({ leida_en: at })
                .where("usuario_id = :userId AND leida_en IS NULL", { userId })
                .andWhere(NOT_WITHDRAWN)
                .execute();
            return result.affected ?? 0;
        });
    }

    findUnnotifiedEntryIds(window: UnnotifiedWindow): Promise<string[]> {
        return this.guard(async () => {
            const rows = await this.manager.query<{ id: string }[]>(
                `SELECT h.id FROM liquidacion_historial h
                 WHERE h.creado_en >= $1 AND h.creado_en < $2
                   AND NOT EXISTS (SELECT 1 FROM notificaciones n WHERE n.historial_id = h.id)
                   AND EXISTS (SELECT 1 FROM liquidaciones l JOIN users u ON u.id IN (l.de_usuario_id, l.para_usuario_id)
                               WHERE l.id = h.liquidacion_id AND u.id IS DISTINCT FROM h.actor_id
                                 AND u.deleted_at IS NULL)
                 ORDER BY h.creado_en, h.seq
                 LIMIT $3`,
                [window.after, window.before, window.limit],
            );
            return rows.map((row) => row.id);
        });
    }

    private async loadVisible(id: string, userId: string): Promise<Notification | null> {
        const row = await this.manager
            .getRepository(notificationSchema)
            .createQueryBuilder("n")
            .where("n.id = :id AND n.usuario_id = :userId", { id, userId })
            .andWhere(NOT_WITHDRAWN)
            .getOne();
        return row ? toNotification(row) : null;
    }
}
